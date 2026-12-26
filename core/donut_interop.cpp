// Flat C API over Donut for mycode.ts.
//
// TSLANG's `declare function` binds by literal symbol name only (no C++ name mangling),
// and it can't express virtual overrides, smart pointers or STL types, so everything the
// TypeScript side needs goes through the extern "C" functions below, using opaque handles
// and plain scalars.
//
// C++ owns the application (device manager, window, message loop, teardown order) and every
// GPU resource handed to TypeScript; TypeScript supplies render passes, as objects whose
// methods are the callbacks.
//
// Callbacks: a TypeScript method passed as a callback (`this.onRender`) arrives here as
// two arguments: a function pointer taking `this` first, then the `this` value itself
// (the same lowering tslang's Win32 sample relies on). The TypeScript object is referenced
// only from C++ heap memory here, which the GC does not scan, so the TypeScript side must
// keep it alive (e.g. in a module-level variable) until Donut_DestroyApp.

#ifdef _WIN32
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#include <wincodec.h>
#else
#include <dlfcn.h>
#endif

#include <donut/app/ApplicationBase.h>
#include <donut/app/Camera.h>
#include <donut/app/DeviceManager.h>
#include <donut/app/UserInterfaceUtils.h>
#include <donut/app/imgui_renderer.h>
#include <imgui.h>
#include <donut/core/json.h>
#include <donut/core/log.h>
#include <donut/core/vfs/VFS.h>
#include <json/json.h>
#include <fstream>
#include <regex>
#include <donut/engine/BindingCache.h>
#include <donut/engine/CommonRenderPasses.h>
#include <donut/engine/DescriptorTableManager.h>
#include <donut/engine/ShaderFactory.h>
#include <donut/engine/DDSFile.h>
#include <donut/engine/TextureCache.h>
#include <stb_image_write.h>
#include <donut/engine/FramebufferFactory.h>
#include <donut/engine/Scene.h>
#include <donut/engine/ThreadPool.h>
#include <donut/engine/View.h>
#include <donut/render/BloomPass.h>
#include <donut/render/CascadedShadowMap.h>
#include <donut/render/DeferredLightingPass.h>
#include <donut/render/DepthPass.h>
#include <donut/render/DLSS.h>
#include <donut/render/DrawStrategy.h>
#include <donut/render/EnvironmentMapPass.h>
#include <donut/render/ForwardShadingPass.h>
#include <donut/render/GBuffer.h>
#include <donut/render/GBufferFillPass.h>
#include <donut/render/GeometryPasses.h>
#include <donut/render/LightProbeProcessingPass.h>
#include <donut/render/MipMapGenPass.h>
#include <donut/render/PixelReadbackPass.h>
#include <donut/render/PlanarShadowMap.h>
#include <donut/render/SkyPass.h>
#include <donut/render/SsaoPass.h>
#include <donut/render/TemporalAntiAliasingPass.h>
#include <donut/render/ToneMappingPasses.h>
#include <nvrhi/common/misc.h>
#include <nvrhi/utils.h>

#if DONUT_WITH_DLSS_NR
// DLSS-NR (DLSS 5): the fetched SDK's headers (see CMakeLists.txt). Not nvsdk_ngx_helpers_dlssnr.h,
// which includes a D3D helper header the package doesn't have.
#include <vulkan/vulkan.h>
#include <nvsdk_ngx_vk.h>
#include <nvsdk_ngx_helpers_vk.h>
#include <nvsdk_ngx_defs_dlssnr.h>
#include <nvsdk_ngx_helpers_dlssnr_vk.h>
#include <nvrhi/vulkan.h>
#if DONUT_WITH_DX12
// The D3D12 entry points of NGX, which the package has no DLSS-NR helper for: the feature is driven through
// the generic NGX parameters, as the Vulkan helper does (DlssNrParameters).
#include <nvsdk_ngx.h>
#endif
#endif

#if DONUT_WITH_VULKAN
#include <donut/app/DeviceManager_VK.h>

// NVRHI's Object holds a Vulkan handle as `pointer` where handles are pointers (64-bit targets) and
// as `integer` where they are 64-bit integers (32-bit ones); the *Bits functions keep a handle as
// its 64 bits either way.
template <typename Handle>
static Handle vkHandleFrom(const nvrhi::Object& object)
{
    if constexpr (std::is_pointer_v<Handle>)
        return static_cast<Handle>(object.pointer);
    else
        return static_cast<Handle>(object.integer);
}

template <typename Handle>
static uint64_t vkHandleBits(Handle handle)
{
    if constexpr (std::is_pointer_v<Handle>)
        return reinterpret_cast<uintptr_t>(handle);
    else
        return static_cast<uint64_t>(handle);
}

template <typename Handle>
static Handle vkHandleFromBits(uint64_t bits)
{
    if constexpr (std::is_pointer_v<Handle>)
        return reinterpret_cast<Handle>(static_cast<uintptr_t>(bits));
    else
        return static_cast<Handle>(bits);
}
#endif
#if DONUT_WITH_DX12
#include <donut/app/DeviceManager_DX12.h>
#endif

#if DONUT_WITH_DX11 || DONUT_WITH_DX12
// IDXGIAdapter3::QueryVideoMemoryInfo (Donut_QueryMemoryBudget).
#include <dxgi1_4.h>
#endif
#ifdef _WIN32
// IDXGIOutput6::GetDesc1, whether the window's display is in HDR mode (Donut_IsDisplayHdr), and
// the window's HWND.
#include <dxgi1_6.h>
#pragma comment(lib, "dxgi.lib")
#endif
#if DONUT_WITH_DX11
#include <d3d11_2.h>
#include <nvrhi/d3d11.h>
#endif
#if DONUT_WITH_DX12
// DirectX-Headers' (NVRHI's), so that d3dx12.h matches the d3d12.h Donut's headers include first.
#include <directx/d3d12.h>
#include <nvrhi/d3d12.h>
// For the state objects (work graphs, ray tracing pipelines from DXIL library subobjects).
#include <directx/d3dx12.h>
#include <wrl/client.h>
#endif

#if DONUT_WITH_DLSS_RR
// DLSS Ray Reconstruction (DlssRayReconstruction): the DLSS SDK's NGX headers and its DLSSD helpers (after the
// D3D headers, which the D3D helper's parameter structures use).
#include <nvsdk_ngx.h>
#include <nvsdk_ngx_helpers.h>
#include <nvsdk_ngx_defs_dlssd.h>
#if DONUT_WITH_DX12
#include <nvsdk_ngx_helpers_dlssd_d3d.h>
#endif
#if DONUT_WITH_VULKAN
#include <vulkan/vulkan.h>
#include <nvsdk_ngx_vk.h>
#include <nvsdk_ngx_helpers_vk.h>
#include <nvsdk_ngx_helpers_dlssd_vk.h>
#include <nvrhi/vulkan.h>
#endif
#endif

// Shared with HLSL, so they use the math types unqualified (as Donut's own sources include them).
using namespace donut::math;
#include <donut/shaders/bindless.h>
#include <donut/shaders/light_cb.h>
#include <donut/shaders/material_cb.h>
#include <donut/shaders/view_cb.h>

#include <GLFW/glfw3.h>
#ifdef _WIN32
#define GLFW_EXPOSE_NATIVE_WIN32
#include <GLFW/glfw3native.h>
#endif
// Its implementation is compiled into donut_engine (GltfImporter.cpp).
#include <cgltf.h>
#include "vulkan_samples_gltf.h"

#include <atomic>
#include <chrono>
#include <cstring>
#include <map>
#include <memory>
#include <mutex>
#include <queue>
#include <thread>
#include <unordered_map>
#include <random>
#include <deque>
#include <vector>

#include "donut_api.h"

using donut::app::DeviceManager;

namespace
{
    template <typename Fn>
    struct Callback
    {
        Fn method = nullptr;
        void* thisVal = nullptr;

        explicit operator bool() const { return method != nullptr; }
    };

    struct FrameContext;

    using VoidFn = void (*)(void* thisVal);
    using RenderFn = void (*)(void* thisVal, FrameContext* frame);
    using AnimateFn = void (*)(void* thisVal, double elapsedSeconds);
    using KeyboardFn = int (*)(void* thisVal, int key, int scancode, int action, int mods);
    using MousePosFn = int (*)(void* thisVal, double x, double y);
    using MouseButtonFn = int (*)(void* thisVal, int button, int action, int mods);
    using MouseScrollFn = int (*)(void* thisVal, double xOffset, double yOffset);

    // Passed to the TypeScript render callback; only valid for the duration of that call.
    struct FrameContext
    {
        nvrhi::ICommandList* commandList;
        nvrhi::IFramebuffer* framebuffer;
        // What executeCommandList returned for this pass's previous frame (0 before the first).
        uint64_t previousSubmission;
        // Built up by Donut_BeginDraw / Donut_Draw* and used by Donut_DrawIndexed / Donut_DrawVertices.
        nvrhi::GraphicsState draw;
        // Donut_BeginMeshDraw's pipeline: Donut_DrawMeshTasks takes the rest from `draw`.
        nvrhi::IMeshletPipeline* meshletPipeline = nullptr;
    };

    // What Donut_CreateGraphicsPipelineDesc and Donut_CreateMeshletPipelineDesc return: a graphics
    // pipeline description, plus the amplification and mesh shaders of a meshlet pipeline.
    struct PipelineDesc : nvrhi::GraphicsPipelineDesc
    {
        nvrhi::ShaderHandle AS;
        nvrhi::ShaderHandle MS;
    };

    class TsRenderPass : public donut::app::IRenderPass
    {
    public:
        explicit TsRenderPass(DeviceManager* deviceManager)
            : IRenderPass(deviceManager)
        {
            m_CommandList = GetDevice()->createCommandList();
        }

        void Render(nvrhi::IFramebuffer* framebuffer) override
        {
            m_CommandList->open();

            if (m_Render)
            {
                FrameContext frame{ m_CommandList, framebuffer, m_LastSubmission };
                m_Render.method(m_Render.thisVal, &frame);
            }

            m_CommandList->close();
            m_LastSubmission = GetDevice()->executeCommandList(m_CommandList);
        }

        void Animate(float elapsedTimeSeconds) override
        {
            if (m_Animate)
                m_Animate.method(m_Animate.thisVal, elapsedTimeSeconds);
        }

        void BackBufferResizing() override
        {
            if (m_BackBufferResizing)
                m_BackBufferResizing.method(m_BackBufferResizing.thisVal);
        }

        bool KeyboardUpdate(int key, int scancode, int action, int mods) override
        {
            return m_Keyboard && m_Keyboard.method(m_Keyboard.thisVal, key, scancode, action, mods) != 0;
        }

        bool MousePosUpdate(double x, double y) override
        {
            return m_MousePos && m_MousePos.method(m_MousePos.thisVal, x, y) != 0;
        }

        bool MouseButtonUpdate(int button, int action, int mods) override
        {
            return m_MouseButton && m_MouseButton.method(m_MouseButton.thisVal, button, action, mods) != 0;
        }

        bool MouseScrollUpdate(double xOffset, double yOffset) override
        {
            return m_MouseScroll && m_MouseScroll.method(m_MouseScroll.thisVal, xOffset, yOffset) != 0;
        }

        bool ShouldAnimateUnfocused() override { return m_RunWhenUnfocused; }
        bool ShouldRenderUnfocused() override { return m_RunWhenUnfocused; }

        bool m_RunWhenUnfocused = false;
        Callback<RenderFn> m_Render;
        Callback<AnimateFn> m_Animate;
        Callback<VoidFn> m_BackBufferResizing;
        Callback<KeyboardFn> m_Keyboard;
        Callback<MousePosFn> m_MousePos;
        Callback<MouseButtonFn> m_MouseButton;
        Callback<MouseScrollFn> m_MouseScroll;

    private:
        nvrhi::CommandListHandle m_CommandList;
        uint64_t m_LastSubmission = 0;
    };

    // Donut's ImGui renderer, with the UI built by a TypeScript callback (using the Donut_ImGui*
    // functions) every frame.
    class TsImGuiPass : public donut::app::ImGui_Renderer
    {
    public:
        explicit TsImGuiPass(DeviceManager* deviceManager)
            : ImGui_Renderer(deviceManager)
        {
            ImGui::GetIO().IniFilename = nullptr;
        }

        Callback<VoidFn> m_BuildUI;
        // Where the UI is drawn instead of the back buffer (Donut_SetImGuiPassFramebuffer), if set.
        nvrhi::FramebufferHandle m_Framebuffer;

        void Render(nvrhi::IFramebuffer* framebuffer) override
        {
            ImGui_Renderer::Render(m_Framebuffer ? m_Framebuffer.Get() : framebuffer);
        }

        // Draws into framebuffer as a layer (Donut_SetImGuiPassLayerFramebuffer): the alpha accumulates the UI's
        // coverage (One, InvSrcAlpha) instead of Donut's (InvSrcAlpha, Zero); the color's blending stays, which
        // over a target cleared to 0 leaves it premultiplied. The pipeline is made again for the new target.
        void SetLayerFramebuffer(nvrhi::IFramebuffer* framebuffer)
        {
            m_Framebuffer = framebuffer;
            nvrhi::BlendState::RenderTarget& blend = imgui_nvrhi->basePSODesc.renderState.blendState.targets[0];
            blend.setSrcBlendAlpha(framebuffer ? nvrhi::BlendFactor::One : nvrhi::BlendFactor::InvSrcAlpha)
                .setDestBlendAlpha(framebuffer ? nvrhi::BlendFactor::InvSrcAlpha : nvrhi::BlendFactor::Zero);
            imgui_nvrhi->pso = nullptr;
        }

        // For the Donut_ImGui* functions; the base class keeps these protected.
        using ImGui_Renderer::BeginFullScreenWindow;
        using ImGui_Renderer::DrawScreenCenteredText;
        using ImGui_Renderer::EndFullScreenWindow;

    protected:
        void buildUI() override
        {
            if (m_BuildUI)
                m_BuildUI.method(m_BuildUI.thisVal);
        }
    };

    // Bits of Donut_GetMemoryHeapFlags: Vulkan's VkMemoryHeapFlags.
    enum MemoryHeapFlag
    {
        MemoryHeapFlag_DeviceLocal = 1,
        MemoryHeapFlag_MultiInstance = 2,
    };

    // A memory heap's state (Donut_QueryMemoryBudget): this process's usage and its budget, in bytes,
    // and the heap's MemoryHeapFlag bits.
    struct MemoryHeap
    {
        double usage = 0.0;
        double budget = 0.0;
        int flags = 0;
    };

    // A test mode app's back buffers, in place of a swap chain's.
    // Held by the async compute loops' worker threads (AsyncComputeLoop) while they submit to the
    // compute queue, and by WaitForIdleSynchronized: Vulkan's vkDeviceWaitIdle (NVRHI's
    // waitForIdle) needs every queue of the device externally synchronized, and the validation
    // layer reported a worker's vkQueueSubmit at the same time as the render thread's wait.
    std::mutex g_QueueSubmitMutex;

    // With DONUT_SOFTWARE_ADAPTER set (CI runners without a GPU, or to run as they do): on D3D11 and
    // D3D12 the index of the DXGI adapter that renders in software (WARP, Microsoft Basic Render
    // Driver); -1 otherwise, Donut's choice. On Vulkan the loader's VK_DRIVER_FILES picks the driver
    // (lavapipe) instead.
    int SoftwareAdapterIndex(nvrhi::GraphicsAPI api)
    {
#if DONUT_WITH_DX11 || DONUT_WITH_DX12
        const char* software = getenv("DONUT_SOFTWARE_ADAPTER");
        if (!software || !*software || api == nvrhi::GraphicsAPI::VULKAN)
            return -1;
        Microsoft::WRL::ComPtr<IDXGIFactory1> factory;
        if (FAILED(CreateDXGIFactory1(IID_PPV_ARGS(&factory))))
            return -1;
        Microsoft::WRL::ComPtr<IDXGIAdapter1> adapter;
        for (UINT i = 0; factory->EnumAdapters1(i, &adapter) != DXGI_ERROR_NOT_FOUND; i++)
        {
            DXGI_ADAPTER_DESC1 desc;
            if (SUCCEEDED(adapter->GetDesc1(&desc)) && (desc.Flags & DXGI_ADAPTER_FLAG_SOFTWARE) != 0)
                return int(i);
        }
        printf("DONUT_SOFTWARE_ADAPTER: no software DXGI adapter\n");
#else
        (void)api;
#endif
        return -1;
    }

    // device->waitForIdle(), not while a worker thread submits (g_QueueSubmitMutex).
    void WaitForIdleSynchronized(nvrhi::IDevice* device)
    {
        std::lock_guard lock(g_QueueSubmitMutex);
        device->waitForIdle();
    }

    struct OffscreenBackBuffers
    {
        std::vector<nvrhi::TextureHandle> textures;
        std::vector<nvrhi::FramebufferHandle> framebuffers;
        // Signaled on the graphics queue after each back buffer's frame: Donut_RunApp waits for
        // the one of the back buffer it renders into next, as a swap chain does. Unthrottled,
        // the CPU ran so far ahead that volatile constant buffers ran out of versions on Vulkan.
        std::vector<nvrhi::EventQueryHandle> frameQueries;
        uint32_t current = 0;
        int frameCount = 0;
        double frameSeconds = 0.0;
        // Set by Donut_CloseWindow: Donut_RunApp stops after the current frame.
        bool closeRequested = false;
    };

    struct App
    {
        std::unique_ptr<DeviceManager> deviceManager;
        // Sees the example's shaders under "app/" and Donut's framework shaders under "donut/".
        std::shared_ptr<donut::engine::ShaderFactory> shaderFactory;
        std::vector<std::unique_ptr<TsRenderPass>> passes;
        // GPU resources handed to TypeScript as raw pointers; the app holds the reference.
        std::unordered_map<nvrhi::IResource*, nvrhi::RefCountPtr<nvrhi::IResource>> resources;
        // Other C++ objects handed to TypeScript as raw pointers (scenes, cameras, ...).
        std::unordered_map<void*, std::shared_ptr<void>> objects;
        // Passes that aren't TsRenderPass (e.g. the ImGui one).
        std::vector<std::unique_ptr<donut::app::IRenderPass>> otherPasses;
        // Texture caches that register their textures in a descriptor table, by its manager.
        std::unordered_map<void*, std::shared_ptr<donut::engine::TextureCache>> bindlessTextureCaches;
        // IndirectDrawSupport bits (Donut_GetIndirectDrawSupport).
        int indirectDrawSupport = 0;
        // Whether pixel shaders can write to and do atomics on UAVs (Donut_HasFragmentStoresAndAtomics).
        bool fragmentStoresAndAtomics = false;
        // Whether 2D textures can be tiled, with residency queries in shaders (Donut_HasSparseResidency).
        bool sparseResidency = false;
        // Vulkan's pipelineStatisticsQuery feature, enabled (Donut_CreateMeshPipelineStatistics).
        bool pipelineStatisticsQuery = false;
        // Whether draws can be skipped by a value in a buffer (Donut_HasConditionalRendering).
        bool conditionalRendering = false;
        // Textures written by the CPU without a copy on the GPU (Donut_CreateHostCopiedTexture).
        bool hostImageCopy = false;
        // Descriptor sets in buffers (Donut_HasDescriptorBuffers).
        bool descriptorBuffers = false;
        // Whether pixel shaders can use rasterizer ordered views (Donut_HasRasterizerOrderedViews).
        bool rasterizerOrderedViews = false;
        // Whether pixel shaders can read barycentrics and per-vertex attributes (Donut_HasBarycentrics).
        bool barycentrics = false;
        // ComputeDerivatives bits: derivatives in compute shaders (Donut_GetComputeShaderDerivatives).
        int computeShaderDerivatives = 0;
        // Whether blend states can do logic operations (Donut_HasLogicOps).
        bool logicOps = false;
        // Whether pipelines can test the depth target against bounds (Donut_HasDepthBoundsTest).
        bool depthBoundsTest = false;
        // ShaderExecutionReordering value (Donut_GetShaderExecutionReordering).
        int shaderExecutionReordering = 0;
        // Whether shaders can compute with 16-bit types and read them from buffers
        // (Donut_HasNative16BitShaderOps), and from push constants too (Donut_HasNative16BitConstants).
        bool native16Bit = false;
        bool native16BitConstants = false;
        // AdvancedBlend bits (Donut_GetAdvancedBlendOperations).
        int advancedBlendOperations = 0;
        // Whether pixel shaders can ask for full quads (Donut_HasShaderQuadControl).
        bool shaderQuadControl = false;
        // The memory heaps as Donut_QueryMemoryBudget last found them.
        std::vector<MemoryHeap> memoryHeaps;
        // LineRasterization bits (Donut_GetLineRasterizationModes) and the widest line
        // (Donut_GetMaxLineWidth).
        int lineRasterizationModes = 0;
        float maxLineWidth = 1.f;
        // The back buffers of an app created in test mode (Donut_SetTestMode): render targets of
        // a headless device, which Donut_RunApp renders a set number of frames into.
        std::unique_ptr<OffscreenBackBuffers> offscreen;
        // Shader printf (AppOption_ShaderPrintf): the validation layer's messenger (a
        // VkDebugUtilsMessengerEXT, null without printf), the messages it has received since
        // Donut_UpdateShaderPrintfOutput last took them, and the ones that call took.
        uint64_t printfMessenger = 0;  // vkHandleBits
        std::mutex printfMutex;
        std::vector<std::string> printfReceived;
        std::vector<std::string> printfLines;

        nvrhi::IDevice* device() const { return deviceManager->GetDevice(); }

        // Executes a command list (Donut_ExecuteCommandList) and holds it until the GPU has
        // finished it: its upload and scratch memory (texture uploads, acceleration structure
        // builds) belongs to the command list, not to the submission, so TypeScript releasing it
        // right after executing it would free memory the GPU still reads.
        void ExecuteCommandList(nvrhi::ICommandList* commandList)
        {
            RetireCommandLists();
            device()->executeCommandList(commandList);
            nvrhi::EventQueryHandle finished = device()->createEventQuery();
            device()->setEventQuery(finished, nvrhi::CommandQueue::Graphics);
            m_PendingCommandLists.push_back({ commandList, finished });
        }

        // Releases the held command lists the GPU has finished (every frame, and on execution).
        void RetireCommandLists()
        {
            m_PendingCommandLists.erase(std::remove_if(m_PendingCommandLists.begin(), m_PendingCommandLists.end(),
                [this](const PendingCommandList& pending) { return device()->pollEventQuery(pending.finished); }),
                m_PendingCommandLists.end());
        }

        template <typename T>
        T* OwnObject(std::shared_ptr<T> object)
        {
            T* raw = object.get();
            if (raw)
                objects.emplace(raw, std::move(object));
            return raw;
        }

        // The shared_ptr of an object handed out by OwnObject, for C++ objects that reference it.
        template <typename T>
        std::shared_ptr<T> SharedObject(void* object) const
        {
            auto it = objects.find(object);
            return it != objects.end() ? std::static_pointer_cast<T>(it->second) : nullptr;
        }

        // Worker threads for C++ tasks; tslang code must not run on them (the GC doesn't know them).
        donut::engine::ThreadPool* threadPool()
        {
            if (!m_ThreadPool)
                m_ThreadPool = std::make_unique<donut::engine::ThreadPool>();
            return m_ThreadPool.get();
        }

        // Created on first use: they load Donut's framework shaders, which most examples don't need.
        donut::engine::CommonRenderPasses* commonPasses()
        {
            return sharedCommonPasses().get();
        }

        const std::shared_ptr<donut::engine::CommonRenderPasses>& sharedCommonPasses()
        {
            if (!m_CommonPasses)
                m_CommonPasses = std::make_shared<donut::engine::CommonRenderPasses>(device(), shaderFactory);
            return m_CommonPasses;
        }

        // Same, for use in a frame: CommonRenderPasses uploads its textures on a command list of its own, which
        // can't be open (immediate) beside the frame's, so the first use in a frame submits what the frame has
        // recorded and goes on recording after (as Donut_FlushFrameCommandList).
        donut::engine::CommonRenderPasses* frameCommonPasses(nvrhi::ICommandList* frameCommandList)
        {
            if (!m_CommonPasses)
            {
                frameCommandList->close();
                device()->executeCommandList(frameCommandList);
                sharedCommonPasses();
                frameCommandList->open();
            }
            return m_CommonPasses.get();
        }

        // Loads files relative to the executable's directory.
        const std::shared_ptr<donut::engine::TextureCache>& textureCache()
        {
            if (!m_TextureCache)
                m_TextureCache = std::make_shared<donut::engine::TextureCache>(
                    device(), std::make_shared<donut::vfs::NativeFileSystem>(), nullptr);
            return m_TextureCache;
        }

        donut::engine::BindingCache* bindingCache()
        {
            if (!m_BindingCache)
                m_BindingCache = std::make_unique<donut::engine::BindingCache>(device());
            return m_BindingCache.get();
        }

        // Holds a reference to a GPU resource handed to TypeScript as a raw pointer, returned
        // with its own type (Donut_ReleaseResource drops the reference).
        template <typename T>
        T* Own(T* resource)
        {
            if (!resource)
                return nullptr;
            resources.emplace(resource, resource);
            return resource;
        }

        template <typename T>
        T* Own(const nvrhi::RefCountPtr<T>& resource)
        {
            return Own(resource.Get());
        }

        ~App()
        {
            // Tasks may still be recording commands with the objects below.
            if (m_ThreadPool)
                m_ThreadPool->WaitForTasks();
            m_ThreadPool.reset();

            // Everything created on the device goes before the device itself.
            WaitForIdleSynchronized(device());
            m_PendingCommandLists.clear();

            for (auto& pass : otherPasses)
                deviceManager->RemoveRenderPass(pass.get());
            otherPasses.clear();
            for (auto& pass : passes)
                deviceManager->RemoveRenderPass(pass.get());
            passes.clear();
            bindlessTextureCaches.clear();
            objects.clear();
            resources.clear();
            m_BindingCache.reset();
            m_TextureCache.reset();
            m_CommonPasses.reset();
            shaderFactory.reset();
            offscreen.reset();

#if DONUT_WITH_VULKAN
            if (printfMessenger)
            {
                VULKAN_HPP_DEFAULT_DISPATCHER.vkDestroyDebugUtilsMessengerEXT(
                    device()->getNativeObject(nvrhi::ObjectTypes::VK_Instance),
                    vkHandleFromBits<VkDebugUtilsMessengerEXT>(printfMessenger), nullptr);
            }
#endif
            deviceManager->Shutdown();
        }

    private:
        struct PendingCommandList
        {
            nvrhi::CommandListHandle commandList;
            nvrhi::EventQueryHandle finished;
        };
        std::vector<PendingCommandList> m_PendingCommandLists;
        std::shared_ptr<donut::engine::CommonRenderPasses> m_CommonPasses;
        std::unique_ptr<donut::engine::BindingCache> m_BindingCache;
        std::shared_ptr<donut::engine::TextureCache> m_TextureCache;
        std::unique_ptr<donut::engine::ThreadPool> m_ThreadPool;
    };

    // Set by Donut_SetExecutablePath; empty means the module's own path (below).
    std::filesystem::path g_ExecutablePath;

    // The module this code is linked into: the example executable, or donut_interop_shared.dll
    // (libdonut_interop_shared.so) when a TypeScript file runs under tslang's JIT (where the process
    // is tslang, far from bin/).
    // Shaders and media are looked up next to it.
    std::filesystem::path GetExecutablePath()
    {
        if (!g_ExecutablePath.empty())
            return g_ExecutablePath;
#ifdef _WIN32
        HMODULE module = nullptr;
        GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT,
            reinterpret_cast<LPCWSTR>(&GetExecutablePath), &module);
        wchar_t path[MAX_PATH] = {};
        GetModuleFileNameW(module, path, MAX_PATH);
        return std::filesystem::path(path);
#else
        // libdonut_interop_shared.so under the JIT: /proc/self/exe would be tslang.
        Dl_info info = {};
        if (dladdr(reinterpret_cast<void*>(&GetExecutablePath), &info) && info.dli_fname && info.dli_fname[0])
            return std::filesystem::absolute(info.dli_fname);
        return std::filesystem::read_symlink("/proc/self/exe");
#endif
    }

    // Set by Donut_SetAppName; empty means the executable's name.
    std::string g_AppName;

    // Each example executable loads its shaders from bin/shaders/<executable name>/<api>, and
    // Donut's own from bin/shaders/framework/<api> (DONUT_SHADERS_OUTPUT_DIR in CMakeLists.txt).
    // Releases the app's finished command lists every frame (App::RetireCommandLists).
    class RetireCommandListsPass : public donut::app::IRenderPass
    {
    public:
        RetireCommandListsPass(DeviceManager* deviceManager, App* app)
            : IRenderPass(deviceManager)
            , m_App(app)
        { }

        void Animate(float fElapsedTimeSeconds) override { m_App->RetireCommandLists(); }

    private:
        App* m_App;
    };

    // Test mode (Donut_SetTestMode): the frames Donut_RunApp renders, 0 for a window, and the
    // time each frame advances by.
    int g_TestFrameCount = 0;
    double g_TestFrameSeconds = 1.0 / 60.0;
    // The image file -testOutput names (Donut_ParseTestArgs), empty if none.
    std::string g_TestOutput;
    // -hiddenWindow <frames> (Donut_ParseTestArgs): the app created next has its window, swap chain and
    // message loop as usual, but the window is never shown, and the loop ends after that many presented
    // frames; 0 for a visible window. The windowed path checked without a window on the desktop.
    int g_HiddenWindowFrames = 0;

    // A hidden window's app: frames rendered although the window never has the focus, and the window
    // closed after g_HiddenWindowFrames of them.
    class HiddenWindowPass : public donut::app::IRenderPass
    {
    public:
        HiddenWindowPass(DeviceManager* deviceManager, int frames)
            : IRenderPass(deviceManager)
            , m_FramesLeft(frames)
        { }

        bool ShouldRenderUnfocused() override { return true; }

        void Render(nvrhi::IFramebuffer*) override
        {
            if (--m_FramesLeft <= 0)
                glfwSetWindowShouldClose(GetDeviceManager()->GetWindow(), GLFW_TRUE);
        }

    private:
        int m_FramesLeft;
    };

    // The device manager's render passes and frame index: protected members, reached through
    // pointers to members named from a derived class (as DeviceManagerVKAccess below).
    struct DeviceManagerAccess : DeviceManager
    {
        static std::list<donut::app::IRenderPass*>& RenderPasses(DeviceManager* deviceManager)
        {
            return deviceManager->*(&DeviceManagerAccess::m_vRenderPasses);
        }

        static uint32_t& FrameIndex(DeviceManager* deviceManager)
        {
            return deviceManager->*(&DeviceManagerAccess::m_FrameIndex);
        }

        static donut::app::DeviceCreationParameters& Params(DeviceManager* deviceManager)
        {
            return deviceManager->*(&DeviceManagerAccess::m_DeviceParams);
        }

        // The device manager's resize: the passes' resizing callbacks, the swap chain resized (with
        // the parameters' format), the passes' resized callbacks.
        static void Resize(DeviceManager* deviceManager)
        {
            (deviceManager->*(&DeviceManagerAccess::BackBufferResizing))();
            (deviceManager->*(&DeviceManagerAccess::ResizeSwapChain))();
            (deviceManager->*(&DeviceManagerAccess::BackBufferResized))();
        }
    };

    App* MakeApp(std::unique_ptr<DeviceManager> deviceManager, nvrhi::GraphicsAPI api)
    {
        const std::filesystem::path exe = GetExecutablePath();
        const std::filesystem::path shaders = exe.parent_path() / "shaders";
        const char* shaderType = donut::app::GetShaderTypeName(api);
        const std::filesystem::path appName = g_AppName.empty() ? exe.stem() : std::filesystem::path(g_AppName);

        auto rootFS = std::make_shared<donut::vfs::RootFileSystem>();
        rootFS->mount("/shaders/donut", shaders / "framework" / shaderType);
        rootFS->mount("/shaders/app", shaders / appName / shaderType);

        auto* app = new App();
        app->deviceManager = std::move(deviceManager);
        app->shaderFactory = std::make_shared<donut::engine::ShaderFactory>(app->device(), rootFS, "/shaders");

        auto retirePass = std::make_unique<RetireCommandListsPass>(app->deviceManager.get(), app);
        app->deviceManager->AddRenderPassToBack(retirePass.get());
        app->otherPasses.push_back(std::move(retirePass));
        return app;
    }

    // Adapters of one graphics API. Holds the device manager whose instance enumerated them;
    // no device is ever created on it.
    struct AdapterList
    {
        std::unique_ptr<DeviceManager> deviceManager;
        std::vector<donut::app::AdapterInfo> adapters;
    };

    // Cameras are handed to TypeScript as BaseCamera pointers, whatever their type.
    donut::app::ThirdPersonCamera* AsThirdPersonCamera(donut::app::BaseCamera* camera)
    {
        return static_cast<donut::app::ThirdPersonCamera*>(camera);
    }

    // A cube map render target (color + depth, one array slice per face) and the view that
    // renders into it.
    struct CubemapTarget
    {
        nvrhi::TextureHandle colorBuffer;
        nvrhi::TextureHandle depthBuffer;
        std::unique_ptr<donut::engine::FramebufferFactory> framebuffer;
        donut::engine::CubemapView view;
    };

    // Records the scene, as seen by one face of the cube map view, into a command list (opens
    // and closes it). Only touches C++ objects, so it can run on worker threads.
    void RenderCubemapFace(CubemapTarget* target, int face, nvrhi::ICommandList* commandList,
        donut::engine::Scene* scene, donut::render::ForwardShadingPass* forwardPass)
    {
        const donut::engine::IView* faceView = target->view.GetChildView(donut::engine::ViewType::PLANAR, face);

        commandList->open();
        commandList->clearDepthStencilTexture(target->depthBuffer, faceView->GetSubresources(), true, 0.f, false, 0);
        commandList->clearTextureFloat(target->colorBuffer, faceView->GetSubresources(), nvrhi::Color(0.f));

        donut::render::ForwardShadingPass::Context context;
        forwardPass->PrepareLights(context, commandList, {}, 1.0f, 0.3f, {});

        commandList->setEnableAutomaticBarriers(false);
        commandList->setResourceStatesForFramebuffer(target->framebuffer->GetFramebuffer(*faceView));
        commandList->commitBarriers();

        donut::render::InstancedOpaqueDrawStrategy strategy;

        donut::render::RenderCompositeView(commandList, faceView, faceView, *target->framebuffer,
            scene->GetSceneGraph()->GetRootNode(), strategy, *forwardPass, context);

        commandList->setEnableAutomaticBarriers(true);

        commandList->close();
    }

    // G-buffer plus the texture the deferred lighting pass (or a compute / ray tracing shader)
    // writes the shaded image to, which forward passes can then draw over, depth-tested against
    // the G-buffer depth, through ShadedFramebuffer.
    struct GBufferTargets : donut::render::GBufferRenderTargets
    {
        nvrhi::TextureHandle ShadedColor;
        std::shared_ptr<donut::engine::FramebufferFactory> ShadedFramebuffer;

        void Init(nvrhi::IDevice* device, dm::uint2 size, dm::uint sampleCount,
            bool enableMotionVectors, bool useReverseProjection) override
        {
            GBufferRenderTargets::Init(device, size, sampleCount, enableMotionVectors, useReverseProjection);

            nvrhi::TextureDesc textureDesc;
            textureDesc.dimension = nvrhi::TextureDimension::Texture2D;
            textureDesc.initialState = nvrhi::ResourceStates::UnorderedAccess;
            textureDesc.keepInitialState = true;
            textureDesc.debugName = "ShadedColor";
            textureDesc.isUAV = true;
            textureDesc.isRenderTarget = true;
            textureDesc.format = nvrhi::Format::RGBA16_FLOAT;
            textureDesc.width = size.x;
            textureDesc.height = size.y;
            textureDesc.sampleCount = sampleCount;
            ShadedColor = device->createTexture(textureDesc);

            ShadedFramebuffer = std::make_shared<donut::engine::FramebufferFactory>(device);
            ShadedFramebuffer->RenderTargets = { ShadedColor };
            ShadedFramebuffer->DepthTarget = Depth;
        }
    };

    // Forward rendering targets with what temporal anti-aliasing needs: HDR color and depth
    // (rendered to through `framebuffer`), motion vectors, the resolved color and two feedback
    // textures.
    struct TemporalTargets
    {
        nvrhi::TextureHandle depth;
        nvrhi::TextureHandle hdrColor;
        nvrhi::TextureHandle resolvedColor;
        nvrhi::TextureHandle feedback1;
        nvrhi::TextureHandle feedback2;
        nvrhi::TextureHandle motionVectors;
        std::shared_ptr<donut::engine::FramebufferFactory> framebuffer;
    };

    // Render targets of Donut's full renderer (Donut-Samples' feature_demo RenderTargets): the
    // G-buffer (with motion vectors, reverse-Z depth), HDR color and material IDs (all with the
    // sample count), then single-sample resolved color (with mips, to test MipMapGenPass), TAA
    // feedback, LDR color and ambient occlusion; placed in one heap where virtual resources are
    // supported.
    struct SceneRenderTargets : donut::render::GBufferRenderTargets
    {
        nvrhi::TextureHandle HdrColor;
        nvrhi::TextureHandle LdrColor;
        nvrhi::TextureHandle MaterialIDs;
        nvrhi::TextureHandle ResolvedColor;
        nvrhi::TextureHandle TemporalFeedback1;
        nvrhi::TextureHandle TemporalFeedback2;
        nvrhi::TextureHandle AmbientOcclusion;

        nvrhi::HeapHandle Heap;

        std::shared_ptr<donut::engine::FramebufferFactory> ForwardFramebuffer;
        std::shared_ptr<donut::engine::FramebufferFactory> HdrFramebuffer;
        std::shared_ptr<donut::engine::FramebufferFactory> LdrFramebuffer;
        std::shared_ptr<donut::engine::FramebufferFactory> ResolvedFramebuffer;
        std::shared_ptr<donut::engine::FramebufferFactory> MaterialIDFramebuffer;

        void Init(nvrhi::IDevice* device, dm::uint2 size, dm::uint sampleCount,
            bool enableMotionVectors, bool useReverseProjection) override
        {
            GBufferRenderTargets::Init(device, size, sampleCount, enableMotionVectors, useReverseProjection);

            nvrhi::TextureDesc desc;
            desc.width = size.x;
            desc.height = size.y;
            desc.isRenderTarget = true;
            desc.useClearValue = true;
            desc.clearValue = nvrhi::Color(1.f);
            desc.sampleCount = sampleCount;
            desc.dimension = sampleCount > 1 ? nvrhi::TextureDimension::Texture2DMS : nvrhi::TextureDimension::Texture2D;
            desc.keepInitialState = true;
            desc.isVirtual = device->queryFeatureSupport(nvrhi::Feature::VirtualResources);

            desc.clearValue = nvrhi::Color(0.f);
            desc.isTypeless = false;
            desc.isUAV = sampleCount == 1;
            desc.format = nvrhi::Format::RGBA16_FLOAT;
            desc.initialState = nvrhi::ResourceStates::RenderTarget;
            desc.debugName = "HdrColor";
            HdrColor = device->createTexture(desc);

            desc.format = nvrhi::Format::RG16_UINT;
            desc.isUAV = false;
            desc.debugName = "MaterialIDs";
            MaterialIDs = device->createTexture(desc);

            // The render targets below this point are non-MSAA
            desc.sampleCount = 1;
            desc.dimension = nvrhi::TextureDimension::Texture2D;

            desc.format = nvrhi::Format::RGBA16_FLOAT;
            desc.isUAV = true;
            desc.mipLevels = uint32_t(floorf(::log2f(float(std::max(desc.width, desc.height)))) + 1.f);
            desc.debugName = "ResolvedColor";
            ResolvedColor = device->createTexture(desc);

            desc.format = nvrhi::Format::RGBA16_SNORM;
            desc.mipLevels = 1;
            desc.debugName = "TemporalFeedback1";
            TemporalFeedback1 = device->createTexture(desc);
            desc.debugName = "TemporalFeedback2";
            TemporalFeedback2 = device->createTexture(desc);

            desc.format = nvrhi::Format::SRGBA8_UNORM;
            desc.isUAV = false;
            desc.debugName = "LdrColor";
            LdrColor = device->createTexture(desc);

            desc.format = nvrhi::Format::R8_UNORM;
            desc.isUAV = true;
            desc.debugName = "AmbientOcclusion";
            AmbientOcclusion = device->createTexture(desc);

            if (desc.isVirtual)
            {
                uint64_t heapSize = 0;
                nvrhi::ITexture* const textures[] = {
                    HdrColor, MaterialIDs, ResolvedColor, TemporalFeedback1, TemporalFeedback2, LdrColor, AmbientOcclusion
                };

                for (auto texture : textures)
                {
                    nvrhi::MemoryRequirements memReq = device->getTextureMemoryRequirements(texture);
                    heapSize = nvrhi::align(heapSize, memReq.alignment);
                    heapSize += memReq.size;
                }

                nvrhi::HeapDesc heapDesc;
                heapDesc.type = nvrhi::HeapType::DeviceLocal;
                heapDesc.capacity = heapSize;
                heapDesc.debugName = "RenderTargetHeap";

                Heap = device->createHeap(heapDesc);

                uint64_t offset = 0;
                for (auto texture : textures)
                {
                    nvrhi::MemoryRequirements memReq = device->getTextureMemoryRequirements(texture);
                    offset = nvrhi::align(offset, memReq.alignment);

                    device->bindTextureMemory(texture, Heap, offset);

                    offset += memReq.size;
                }
            }

            ForwardFramebuffer = std::make_shared<donut::engine::FramebufferFactory>(device);
            ForwardFramebuffer->RenderTargets = { HdrColor };
            ForwardFramebuffer->DepthTarget = Depth;

            HdrFramebuffer = std::make_shared<donut::engine::FramebufferFactory>(device);
            HdrFramebuffer->RenderTargets = { HdrColor };

            LdrFramebuffer = std::make_shared<donut::engine::FramebufferFactory>(device);
            LdrFramebuffer->RenderTargets = { LdrColor };

            ResolvedFramebuffer = std::make_shared<donut::engine::FramebufferFactory>(device);
            ResolvedFramebuffer->RenderTargets = { ResolvedColor };

            MaterialIDFramebuffer = std::make_shared<donut::engine::FramebufferFactory>(device);
            MaterialIDFramebuffer->RenderTargets = { MaterialIDs };
            MaterialIDFramebuffer->DepthTarget = Depth;
        }

        void Clear(nvrhi::ICommandList* commandList) override
        {
            GBufferRenderTargets::Clear(commandList);

            commandList->clearTextureFloat(HdrColor, nvrhi::AllSubresources, nvrhi::Color(0.f));
            commandList->clearTextureFloat(LdrColor, nvrhi::AllSubresources, nvrhi::Color(0.f));
            commandList->clearTextureFloat(ResolvedColor, nvrhi::AllSubresources, nvrhi::Color(0.f));
        }
    };

    // DLSS 5, DLSS 3D-Guided Neural Rendering (DLSS-NR, nvngx_dlssnr.dll): Vulkan, and D3D12 (the package only
    // has Vulkan helpers; the D3D12 path sets the same NGX parameters by hand). It uses the NGX
    // instance a DLSS object initialized on the device (DLSS_VK's constructor; its destructor shuts NGX
    // down), so it holds that object. It runs over the tone-mapped image, as RTX Remix does: gamma-encoded
    // SDR, which LdrColor (SRGBA8) holds; the copies to and from its UNORM textures keep those bytes.
    struct DlssNeuralRendering
    {
#if DONUT_WITH_DLSS_NR
        std::shared_ptr<donut::render::DLSS> dlss;
        nvrhi::DeviceHandle device;
        NVSDK_NGX_Parameter* parameters = nullptr;
        NVSDK_NGX_Handle* feature = nullptr;
        nvrhi::CommandListHandle featureCommandList;
        nvrhi::TextureHandle input;
        nvrhi::TextureHandle output;
        uint32_t width = 0;
        uint32_t height = 0;
        bool evaluateFailed = false;
        bool d3d12 = false;

        void ReleaseFeature()
        {
            if (feature)
            {
                device->waitForIdle();
#if DONUT_WITH_DX12
                if (d3d12)
                    NVSDK_NGX_D3D12_ReleaseFeature(feature);
                else
#endif
                    NVSDK_NGX_VULKAN_ReleaseFeature(feature);
                feature = nullptr;
            }
        }

        ~DlssNeuralRendering()
        {
            ReleaseFeature();
            if (parameters)
            {
#if DONUT_WITH_DX12
                if (d3d12)
                    NVSDK_NGX_D3D12_DestroyParameters(parameters);
                else
#endif
                    NVSDK_NGX_VULKAN_DestroyParameters(parameters);
            }
        }
#endif
    };

    // A JSON file read for its values by path (Donut_LoadJsonDocument): tslang has no JSON.parse.
    struct JsonDocument
    {
        Json::Value root;

        // The value at `path`, "a/b/0/c" (array elements by index; "" the root); null where missing.
        const Json::Value& At(const char* path) const
        {
            static const Json::Value nullValue;
            const Json::Value* node = &root;
            const std::string p = path;
            size_t start = 0;
            while (start < p.size())
            {
                size_t end = p.find('/', start);
                if (end == std::string::npos)
                    end = p.size();
                const std::string key = p.substr(start, end - start);
                if (node->isArray())
                {
                    char* last = nullptr;
                    const long index = std::strtol(key.c_str(), &last, 10);
                    if (key.empty() || *last != 0 || index < 0 || index >= (long)node->size())
                        return nullValue;
                    node = &(*node)[(Json::ArrayIndex)index];
                }
                else if (node->isObject())
                {
                    if (!node->isMember(key))
                        return nullValue;
                    node = &(*node)[key];
                }
                else
                    return nullValue;
                start = end + 1;
            }
            return *node;
        }
    };

    // DLSS Ray Reconstruction (DLSS-RR, nvngx_dlssd.dll): DLSS that denoises as it anti-aliases and upscales, from
    // the noisy radiance and the guides of a path tracer (diffuse and specular albedo, normals with roughness in
    // .w, specular motion vectors, the view's matrices). Donut's DLSS has a DLSS-RR mode without the specular
    // motion vectors and matrices, so this drives the NGX feature itself, with the DLSS SDK's DLSSD helpers, as
    // Streamline's sl.dlss_d plugin does for NVIDIA's RTX Path Tracing sample. Like DlssNeuralRendering, it uses
    // the NGX instance of a DLSS object (which it holds) and parameters of its own.
    struct DlssRayReconstruction
    {
#if DONUT_WITH_DLSS_RR
        std::shared_ptr<donut::render::DLSS> dlss;
        nvrhi::DeviceHandle device;
        NVSDK_NGX_Parameter* parameters = nullptr;
        NVSDK_NGX_Handle* feature = nullptr;
        nvrhi::CommandListHandle featureCommandList;
        uint32_t renderWidth = 0;
        uint32_t renderHeight = 0;
        uint32_t outputWidth = 0;
        uint32_t outputHeight = 0;
        int quality = -1;
        int preset = -1;
        bool evaluateFailed = false;
        bool d3d12 = false;

        void ReleaseFeature()
        {
            if (feature)
            {
                device->waitForIdle();
#if DONUT_WITH_DX12
                if (d3d12)
                    NVSDK_NGX_D3D12_ReleaseFeature(feature);
#endif
#if DONUT_WITH_VULKAN
                if (!d3d12)
                    NVSDK_NGX_VULKAN_ReleaseFeature(feature);
#endif
                feature = nullptr;
            }
        }

        ~DlssRayReconstruction();
#endif
    };

    // A light's shadow map in consecutive slices of an array texture that other lights' shadow maps share (the
    // forward and deferred passes bind one shadow map texture for all the lights): an orthographic view in the
    // first slice, the cascade, and per-object shadows in the ones after it, each fitted to bounds of its own.
    class SlicedShadowMap : public donut::engine::IShadowMap
    {
    public:
        // views[0] is the cascade, the rest the per-object shadows.
        std::vector<std::shared_ptr<donut::render::PlanarShadowMap>> views;
        donut::engine::CompositeView cascadeView;

        SlicedShadowMap(nvrhi::IDevice* device, nvrhi::ITexture* texture, int firstSlice, int slices)
        {
            const nvrhi::TextureDesc& desc = texture->getDesc();
            const nvrhi::Viewport viewport(float(desc.width), float(desc.height));
            for (int slice = 0; slice < slices; slice++)
            {
                auto view = std::make_shared<donut::render::PlanarShadowMap>(device, texture, uint32_t(firstSlice + slice), viewport);
                view->SetupProxyView();
                if (slice > 0)
                    view->SetFalloffDistance(0.f); // as CascadedShadowMap's per-object shadows
                views.push_back(view);
            }
            cascadeView.AddView(views[0]->GetPlanarView());
        }

        dm::float4x4 GetWorldToUvzwMatrix() const override { return views[0]->GetWorldToUvzwMatrix(); }
        const donut::engine::ICompositeView& GetView() const override { return cascadeView; }
        nvrhi::ITexture* GetTexture() const override { return views[0]->GetTexture(); }
        uint32_t GetNumberOfCascades() const override { return 1; }
        const IShadowMap* GetCascade(uint32_t index) const override { return index == 0 ? views[0].get() : nullptr; }
        uint32_t GetNumberOfPerObjectShadows() const override { return uint32_t(views.size() - 1); }
        const IShadowMap* GetPerObjectShadow(uint32_t index) const override
        {
            return index + 1 < views.size() ? views[index + 1].get() : nullptr;
        }
        dm::int2 GetTextureSize() const override { return views[0]->GetTextureSize(); }
        dm::box2 GetUVRange() const override { return views[0]->GetUVRange(); }
        dm::float2 GetFadeRangeInTexels() const override { return views[0]->GetFadeRangeInTexels(); }
        bool IsLitOutOfBounds() const override { return views[0]->IsLitOutOfBounds(); }
        void FillShadowConstants(ShadowConstants& constants) const override { views[0]->FillShadowConstants(constants); }

        void Clear(nvrhi::ICommandList* commandList)
        {
            nvrhi::TextureSubresourceSet subresources = views[0]->GetPlanarView()->GetSubresources();
            subresources.numArraySlices = nvrhi::ArraySlice(views.size());
            const nvrhi::FormatInfo& depthFormatInfo = nvrhi::getFormatInfo(GetTexture()->getDesc().format);
            commandList->clearDepthStencilTexture(GetTexture(), subresources, true, 1.f, depthFormatInfo.hasStencil, 0);
        }
    };

    // A cascaded, a planar or a sliced shadow map (one of the three set), and a framebuffer over its texture.
    struct ShadowMapTarget
    {
        std::shared_ptr<donut::render::CascadedShadowMap> cascaded;
        std::shared_ptr<donut::render::PlanarShadowMap> planar;
        std::shared_ptr<SlicedShadowMap> sliced;
        std::shared_ptr<donut::engine::FramebufferFactory> framebuffer;

        std::shared_ptr<donut::engine::IShadowMap> shadowMap() const
        {
            if (cascaded)
                return cascaded;
            if (sliced)
                return sliced;
            return planar;
        }
    };

    // Light probes sharing one diffuse and one specular cube map array (a cube per probe).
    struct LightProbeSet
    {
        nvrhi::TextureHandle diffuseTexture;
        nvrhi::TextureHandle specularTexture;
        std::vector<std::shared_ptr<donut::engine::LightProbe>> probes;

        std::vector<std::shared_ptr<donut::engine::LightProbe>> EnabledProbes() const
        {
            std::vector<std::shared_ptr<donut::engine::LightProbe>> enabled;
            for (const auto& probe : probes)
                if (probe->enabled)
                    enabled.push_back(probe);
            return enabled;
        }
    };

    // The environment cube map (color with mips, depth) a light probe is rendered from, and the
    // cube map view that renders it.
    struct LightProbeCapture
    {
        nvrhi::TextureHandle colorTexture;
        nvrhi::TextureHandle depthTexture;
        std::shared_ptr<donut::engine::FramebufferFactory> framebuffer;
        donut::engine::CubemapView view;
        uint32_t mipLevels = 1;
    };

    // Loads scenes on a thread and finishes them on the render thread, as
    // donut::app::ApplicationBase does with asynchronous loading enabled.
    struct SceneLoader
    {
        App* app = nullptr;
        // The scene last loaded, if any.
        std::shared_ptr<donut::engine::Scene> scene;
        // Written by the loading thread; picked up once it has finished.
        std::shared_ptr<donut::engine::Scene> loadedScene;
        std::unique_ptr<std::thread> thread;
        std::atomic<bool> sceneLoaded = false;
        bool allTexturesFinalized = false;

        ~SceneLoader()
        {
            if (thread)
                thread->join();
        }
    };


    // Returned strings that aren't stored in a Donut object stay valid until the next call of the
    // same function.
    const char* ReturnString(std::string& storage, std::string value)
    {
        storage = std::move(value);
        return storage.c_str();
    }

    // Depth formats usable for shadow maps and light probe depth, in order of preference.
    nvrhi::Format ChooseDepthFormat(nvrhi::IDevice* device)
    {
        const nvrhi::Format formats[] = { nvrhi::Format::D24S8, nvrhi::Format::D32, nvrhi::Format::D16, nvrhi::Format::D32S8 };
        const nvrhi::FormatSupport features = nvrhi::FormatSupport::Texture | nvrhi::FormatSupport::DepthStencil
            | nvrhi::FormatSupport::ShaderLoad;
        return nvrhi::utils::ChooseFormat(device, features, formats, std::size(formats));
    }

    // Textures passed between the render thread and the async compute thread, each with the
    // submission (on the other queue) that last used it.
    class TextureQueue
    {
    public:
        void Push(nvrhi::TextureHandle texture, uint64_t lastUse)
        {
            std::lock_guard lock(m_Mutex);
            m_Queue.emplace(std::move(texture), lastUse);
        }

        bool TryPop(nvrhi::TextureHandle& outTexture, uint64_t& outLastUse)
        {
            std::lock_guard lock(m_Mutex);
            if (m_Queue.empty())
                return false;

            outTexture = std::move(m_Queue.front().first);
            outLastUse = m_Queue.front().second;
            m_Queue.pop();
            return true;
        }

    private:
        std::queue<std::pair<nvrhi::TextureHandle, uint64_t>> m_Queue;
        std::mutex m_Mutex;
    };

    // A C++ worker thread that, at a fixed rate, takes a free texture, runs a compute shader over
    // it on the compute queue, and hands it to the render thread; the render thread hands back the
    // texture it stops showing. Cross-queue waits keep each texture used by one queue at a time.
    // Only C++ runs on the worker: tslang code can't run on threads its GC doesn't know about.
    struct AsyncComputeLoop
    {
        nvrhi::DeviceHandle device;
        nvrhi::ComputePipelineHandle pipeline;
        nvrhi::BindingLayoutHandle bindingLayout;
        uint32_t groupsX = 0;
        uint32_t groupsY = 0;
        std::chrono::microseconds interval{};

        nvrhi::CommandListLifetimeTrackerHandle lifetimeTracker;
        nvrhi::CommandListHandle commandList;
        std::unique_ptr<donut::engine::BindingCache> bindings;

        TextureQueue renderToCompute;
        TextureQueue computeToRender;
        // Only touched by the render thread.
        nvrhi::TextureHandle current;

        // Binding sets the app made for its textures (Donut_AddAsyncComputeTextureWithBindingSet),
        // used instead of the loop's own; set before the thread starts.
        std::unordered_map<nvrhi::ITexture*, nvrhi::BindingSetHandle> textureBindingSets;
        // Push constants the app set (Donut_SetAsyncComputePushConstants), sent instead of the run
        // index when not empty; the latest values go with each run.
        std::vector<uint8_t> pushConstants;
        std::mutex pushConstantsMutex;

        std::thread thread;
        std::atomic_bool terminate = false;
        std::atomic_bool paused = false;
        std::atomic<uint32_t> runCount = 0;

        ~AsyncComputeLoop() { Stop(); }

        void Stop()
        {
            terminate = true;
            if (thread.joinable())
                thread.join();
        }

        void ThreadProc()
        {
            uint32_t counter = 0;

            while (!terminate)
            {
                const auto nextTimePoint = std::chrono::steady_clock::now() + interval;
                lifetimeTracker->runGarbageCollection();

                nvrhi::TextureHandle texture;
                uint64_t textureLastUse = 0;
                while (!terminate && (paused || !renderToCompute.TryPop(texture, textureLastUse)))
                    std::this_thread::yield();

                if (terminate)
                    break;

                commandList->open();

                nvrhi::BindingSetHandle bindingSet;
                if (auto it = textureBindingSets.find(texture.Get()); it != textureBindingSets.end())
                {
                    bindingSet = it->second;
                }
                else
                {
                    nvrhi::BindingSetDesc bindingDesc;
                    bindingDesc.addItem(nvrhi::BindingSetItem::Texture_UAV(0, texture));
                    bindingDesc.addItem(nvrhi::BindingSetItem::PushConstants(0, sizeof(uint32_t)));
                    bindingSet = bindings->GetOrCreateBindingSet(bindingDesc, bindingLayout);
                }

                nvrhi::ComputeState state;
                state.pipeline = pipeline;
                state.bindings = { bindingSet };
                commandList->setComputeState(state);
                {
                    std::lock_guard lock(pushConstantsMutex);
                    if (pushConstants.empty())
                        commandList->setPushConstants(&counter, sizeof(counter));
                    else
                        commandList->setPushConstants(pushConstants.data(), pushConstants.size());
                }
                commandList->dispatch(groupsX, groupsY);

                commandList->close();

                {
                    std::lock_guard lock(g_QueueSubmitMutex);
                    if (textureLastUse > 0)
                        device->queueWaitForCommandList(nvrhi::CommandQueue::Compute, nvrhi::CommandQueue::Graphics, textureLastUse);
                    textureLastUse = device->executeCommandList(commandList, nvrhi::CommandQueue::Compute);
                }

                computeToRender.Push(std::move(texture), textureLastUse);

                counter++;
                runCount++;
                std::this_thread::sleep_until(nextTimePoint);
            }
        }
    };

    // A top-level acceleration structure over a scene's mesh instances, and the bottom-level ones
    // (one per mesh) it instantiates. Only NVRHI's D3D12 backend keeps a BLAS alive from a TLAS,
    // so they're held here.
    struct SceneAccelStructs
    {
        // The builds whose BLASes are held (kHeldBuilds): NVRHI keeps a TLAS's BLASes alive only until
        // it is built again (D3D12; Vulkan and instance-buffer builds not at all), while the frames
        // before may still trace it (Donut's frames in flight, one per swap chain buffer on D3D12),
        // so a BLAS released by the app after its last build stays alive here until no frame can.
        static constexpr size_t kHeldBuilds = 8;
        // So are buffers the app frees while TLASes may still reach them by address (Donut_HoldTopLevelASBuffer:
        // cluster BLASes and their CLASes' storage), and the address buffers of Donut_AddTopLevelASInstanceFromAddress.
        struct Held
        {
            std::vector<nvrhi::rt::AccelStructHandle> blases;
            std::vector<nvrhi::BufferHandle> buffers;
        };
        std::deque<Held> held;
        // Buffers for the next build to hold.
        std::vector<nvrhi::BufferHandle> pendingHeldBuffers;
        // Pending instances whose BLAS address a buffer holds (Donut_AddTopLevelASInstanceFromAddress): the instance's
        // index in pendingInstances, the buffer, the address's byte offset in it.
        struct AddressSource
        {
            size_t instance = 0;
            nvrhi::BufferHandle buffer;
            uint64_t offset = 0;
        };
        std::vector<AddressSource> pendingAddressSources;
        std::unordered_map<std::shared_ptr<donut::engine::MeshInfo>, nvrhi::rt::AccelStructHandle> meshes;
        nvrhi::rt::AccelStructHandle topLevel;
        // Instances for the next Donut_BuildTopLevelAS (Donut_CreateTopLevelAS ones).
        std::vector<nvrhi::rt::InstanceDesc> pendingInstances;
        // Instances in the TLAS's last build (Donut_UpdateTopLevelAS refits only to the same
        // count), -1 before the first.
        int builtInstanceCount = -1;
    };

    // A mesh of one geometry whose vertices and indices change every frame (e.g. particle
    // billboards), with room for maxVertices / maxIndices; its BLAS is sized for those.
    struct DynamicMesh
    {
        std::shared_ptr<donut::engine::BufferGroup> buffers;
        std::shared_ptr<donut::engine::Material> material;
        std::shared_ptr<donut::engine::MeshGeometry> geometry;
        std::shared_ptr<donut::engine::MeshInfo> mesh;
        std::shared_ptr<donut::engine::MeshInstance> instance;
    };

    // BLAS description of a scene mesh: opaque triangles, except alpha-tested geometries (for any-hit
    // shaders); compactable unless the mesh is skinned and rebuilt every frame.
    // onlyOpaqueDomainIsOpaque: instead, every geometry whose material isn't in the Opaque domain
    // is non-opaque (e.g. alpha-blended particles for ray queries), and nothing is compacted.
    nvrhi::rt::AccelStructDesc GetMeshBlasDesc(const donut::engine::MeshInfo& mesh, bool onlyOpaqueDomainIsOpaque = false)
    {
        nvrhi::rt::AccelStructDesc blasDesc;
        blasDesc.isTopLevel = false;
        blasDesc.debugName = mesh.name;

        for (const auto& geometry : mesh.geometries)
        {
            nvrhi::rt::GeometryDesc geometryDesc;
            auto& triangles = geometryDesc.geometryData.triangles;
            triangles.indexBuffer = mesh.buffers->indexBuffer;
            triangles.indexOffset = (mesh.indexOffset + geometry->indexOffsetInMesh) * sizeof(uint32_t);
            triangles.indexFormat = nvrhi::Format::R32_UINT;
            triangles.indexCount = geometry->numIndices;
            triangles.vertexBuffer = mesh.buffers->vertexBuffer;
            triangles.vertexOffset = (mesh.vertexOffset + geometry->vertexOffsetInMesh) * sizeof(dm::float3)
                + mesh.buffers->getVertexBufferRange(donut::engine::VertexAttribute::Position).byteOffset;
            triangles.vertexFormat = nvrhi::Format::RGB32_FLOAT;
            triangles.vertexStride = sizeof(dm::float3);
            triangles.vertexCount = geometry->numVertices;
            geometryDesc.geometryType = nvrhi::rt::GeometryType::Triangles;
            const bool opaque = onlyOpaqueDomainIsOpaque
                ? geometry->material->domain == donut::engine::MaterialDomain::Opaque
                : geometry->material->domain != donut::engine::MaterialDomain::AlphaTested;
            geometryDesc.flags = opaque ? nvrhi::rt::GeometryFlags::Opaque : nvrhi::rt::GeometryFlags::None;
            blasDesc.bottomLevelGeometries.push_back(geometryDesc);
        }

        const bool compact = !onlyOpaqueDomainIsOpaque && !mesh.skinPrototype;
        blasDesc.buildFlags = compact
            ? nvrhi::rt::AccelStructBuildFlags::PreferFastTrace | nvrhi::rt::AccelStructBuildFlags::AllowCompaction
            : nvrhi::rt::AccelStructBuildFlags::PreferFastTrace;
        return blasDesc;
    }

    // A scene geometry and the mesh it belongs to.
    struct SceneGeometry
    {
        donut::engine::MeshInfo* mesh = nullptr;
        donut::engine::MeshGeometry* geometry = nullptr;
    };

    // The geometry of a loaded scene with this globalGeometryIndex (null members if none).
    SceneGeometry FindSceneGeometry(void* scene, int globalGeometryIndex)
    {
        for (const auto& mesh : static_cast<donut::engine::Scene*>(scene)->GetSceneGraph()->GetMeshes())
            for (const auto& geometry : mesh->geometries)
                if (geometry->globalGeometryIndex == globalGeometryIndex)
                    return { mesh.get(), geometry.get() };
        return {};
    }

    // Builds a TLAS over a scene's mesh instances, whose meshes have their BLAS in accelStruct,
    // into an open command list. Each instance's hit group index starts at the global index of
    // its mesh's first geometry times hitGroupStride (0: all instances use the same entries).
    nvrhi::rt::AccelStructHandle BuildSceneTLAS(nvrhi::IDevice* device, nvrhi::ICommandList* commandList,
        const donut::engine::SceneGraph& sceneGraph, uint32_t hitGroupStride)
    {
        std::vector<nvrhi::rt::InstanceDesc> instances;
        for (const auto& instance : sceneGraph.GetMeshInstances())
        {
            const auto& mesh = instance->GetMesh();

            nvrhi::rt::InstanceDesc instanceDesc;
            instanceDesc.bottomLevelAS = mesh->accelStruct;
            instanceDesc.instanceMask = 1;
            instanceDesc.instanceContributionToHitGroupIndex = mesh->geometries[0]->globalGeometryIndex * hitGroupStride;
            dm::affineToColumnMajor(instance->GetNode()->GetLocalToWorldTransformFloat(), instanceDesc.transform);
            instances.push_back(instanceDesc);
        }

        nvrhi::rt::AccelStructDesc tlasDesc;
        tlasDesc.isTopLevel = true;
        tlasDesc.topLevelMaxInstances = instances.size();
        nvrhi::rt::AccelStructHandle tlas = device->createAccelStruct(tlasDesc);
        commandList->buildTopLevelAccelStruct(tlas, instances.data(), instances.size());
        return tlas;
    }

    // Buffer of a mesh's BufferGroup, with data (if any) uploaded by an open command list.
    nvrhi::BufferHandle CreateGeometryBuffer(nvrhi::IDevice* device, nvrhi::ICommandList* commandList,
        const char* debugName, const void* data, uint64_t dataSize, bool isVertexBuffer, bool isInstanceBuffer)
    {
        // The G-buffer fill pass accesses instance buffers as structured on DX12 and Vulkan, and as raw on DX11.
        const bool needStructuredBuffer = isInstanceBuffer && device->getGraphicsAPI() != nvrhi::GraphicsAPI::D3D11;

        nvrhi::BufferDesc desc;
        desc.byteSize = dataSize;
        desc.isIndexBuffer = !isVertexBuffer && !isInstanceBuffer;
        desc.canHaveRawViews = isVertexBuffer || isInstanceBuffer;
        desc.structStride = needStructuredBuffer ? sizeof(InstanceData) : 0;
        desc.debugName = debugName;
        desc.initialState = nvrhi::ResourceStates::CopyDest;
        nvrhi::BufferHandle buffer = device->createBuffer(desc);

        if (data)
        {
            commandList->beginTrackingBufferState(buffer, nvrhi::ResourceStates::CopyDest);
            commandList->writeBuffer(buffer, data, dataSize);
            commandList->setPermanentBufferState(buffer, (isVertexBuffer || isInstanceBuffer)
                ? nvrhi::ResourceStates::ShaderResource
                : nvrhi::ResourceStates::IndexBuffer);
        }

        return buffer;
    }

    // A 4x4 row-major float matrix from TypeScript (16 floats, row-vector convention).
    dm::float4x4 LoadMatrix(const float* m)
    {
        dm::float4x4 result;
        memcpy(&result, m, sizeof(result));
        return result;
    }

    // Loads a scene (path relative to the executable's directory, or absolute) on the app's thread
    // pool into textureCache, and descriptorTable if given, then finishes uploading its textures.
    donut::engine::Scene* LoadScene(App* a, const char* path, const std::shared_ptr<donut::engine::TextureCache>& textureCache,
        const std::shared_ptr<donut::engine::DescriptorTableManager>& descriptorTable, bool finishLoading = true)
    {
        auto nativeFS = std::make_shared<donut::vfs::NativeFileSystem>();
        auto scene = std::make_shared<donut::engine::Scene>(a->device(), *a->shaderFactory, nativeFS,
            textureCache, descriptorTable, nullptr);

        if (!scene->LoadWithThreadPool(GetExecutablePath().parent_path() / path, a->threadPool()))
            return nullptr;

        // What ApplicationBase::SceneLoaded does after a synchronous load.
        textureCache->ProcessRenderingThreadCommands(*a->commonPasses(), 0.f);
        textureCache->LoadingFinished();

        if (finishLoading)
            scene->FinishedLoading(a->deviceManager->GetFrameIndex());
        return a->OwnObject(scene);
    }

    // Buffer uploaded once by an open command list, then kept in permanentState.
    nvrhi::IBuffer* CreateStaticBuffer(App* a, nvrhi::ICommandList* commandList, nvrhi::BufferDesc desc,
        nvrhi::ResourceStates permanentState, const void* data, int byteSize)
    {
        desc.byteSize = static_cast<uint64_t>(byteSize);
        desc.initialState = nvrhi::ResourceStates::CopyDest;
        nvrhi::BufferHandle buffer = a->device()->createBuffer(desc);
        if (!buffer)
            return nullptr;

        commandList->beginTrackingBufferState(buffer, nvrhi::ResourceStates::CopyDest);
        commandList->writeBuffer(buffer, data, static_cast<size_t>(byteSize));
        commandList->setPermanentBufferState(buffer, permanentState);
        return a->Own(buffer);
    }

    // A glTF file (path relative to the executable's directory) with its buffers loaded.
    struct GltfFile
    {
        std::string fileName;
        std::shared_ptr<donut::vfs::IBlob> blob;
        cgltf_data* data = nullptr;

        ~GltfFile()
        {
            if (data)
                cgltf_free(data);
        }

        // Returns false (after logging why) on failure.
        bool Read(const char* path)
        {
            const std::filesystem::path filePath = GetExecutablePath().parent_path() / path;
            fileName = filePath.generic_string();
            donut::vfs::NativeFileSystem fs;
            blob = fs.readFile(filePath);
            if (!blob)
            {
                donut::log::error("Cannot read %s", fileName.c_str());
                return false;
            }

            // The buffers can be files next to the glTF or data URIs.
            cgltf_options options{};
            cgltf_result result = cgltf_parse(&options, blob->data(), blob->size(), &data);
            if (result == cgltf_result_success)
                result = cgltf_load_buffers(&options, data, fileName.c_str());
            if (result != cgltf_result_success)
            {
                donut::log::error("Cannot parse %s", fileName.c_str());
                return false;
            }
            return true;
        }
    };

    // ReadGltfPrimitive (a glTF primitive as the Vulkan-Samples framework reads one) is in
    // core/vulkan_samples_gltf.h, which nri_interop shares.

    // A glTF mesh primitive as the Vulkan-Samples framework loads one (Donut_LoadGltfMesh).
    struct GltfMesh
    {
        // float3 position, float3 normal, float2 texture coordinates.
        nvrhi::BufferHandle vertexBuffer;
        // R32_UINT.
        nvrhi::BufferHandle indexBuffer;
        int indexCount = 0;
    };

    // GltfModel (every mesh primitive of a glTF file, kept on the CPU: Donut_LoadGltfModel) is in
    // core/vulkan_samples_gltf.h too.

    // A bottom-level acceleration structure of one triangle geometry, with the description it's
    // rebuilt from (Donut_CreateTriangleBlas).
    struct TriangleBlas
    {
        nvrhi::rt::AccelStructDesc desc;
        nvrhi::rt::AccelStructHandle accelStruct;
        // The opacity micromap arrays its geometries use (Donut_SetTriangleBlasGeometryOpacityMicromap),
        // kept for as long as the BLAS, and their usage counts, which the geometries point to.
        std::vector<nvrhi::rt::OpacityMicromapHandle> opacityMicromaps;
        std::vector<std::unique_ptr<std::vector<nvrhi::rt::OpacityMicromapUsageCount>>> ommUsageCounts;
    };

    // A texture the CPU wrote (Donut_CreateHostCopiedTexture): NVRHI's handle for it, and on Vulkan
    // the image and memory behind it, which NVRHI doesn't own (freed after the handle).
    struct HostCopiedTexture
    {
        App* app = nullptr;
        nvrhi::TextureHandle texture;
#if DONUT_WITH_VULKAN
        VkImage image = VK_NULL_HANDLE;
        VkDeviceMemory memory = VK_NULL_HANDLE;
#endif

        // NVRHI's handle first, then the image and memory it wraps, once the GPU is done with them.
        ~HostCopiedTexture()
        {
            texture = nullptr;
#if DONUT_WITH_VULKAN
            if (image != VK_NULL_HANDLE || memory != VK_NULL_HANDLE)
            {
                nvrhi::IDevice* device = app->device();
                WaitForIdleSynchronized(device);
                VkDevice vkDevice = device->getNativeObject(nvrhi::ObjectTypes::VK_Device);
                if (image != VK_NULL_HANDLE)
                    VULKAN_HPP_DEFAULT_DISPATCHER.vkDestroyImage(vkDevice, image, nullptr);
                if (memory != VK_NULL_HANDLE)
                    VULKAN_HPP_DEFAULT_DISPATCHER.vkFreeMemory(vkDevice, memory, nullptr);
            }
#endif
        }
    };

    // Values of Donut_AddPushDescriptorBinding's and Donut_AddDescriptorBufferSet's type: the
    // Vulkan descriptor type of a binding.
    enum RawDescriptorType
    {
        RawDescriptor_ConstantBuffer = 0, // VK_DESCRIPTOR_TYPE_UNIFORM_BUFFER
        RawDescriptor_TextureSampler = 1, // VK_DESCRIPTOR_TYPE_COMBINED_IMAGE_SAMPLER
        RawDescriptor_Texture = 2, // VK_DESCRIPTOR_TYPE_SAMPLED_IMAGE
        RawDescriptor_Sampler = 3, // VK_DESCRIPTOR_TYPE_SAMPLER
    };

    // A binding of a raw Vulkan descriptor set layout: its number, RawDescriptorType, the stages
    // that see it (nvrhi::ShaderType bits).
    struct RawBinding
    {
        int binding = 0;
        int type = 0;
        int shaderType = 0;
    };

    // What a raw Vulkan graphics pipeline (PushDescriptorPipeline, DescriptorBufferPipeline) is
    // made of: NVRHI's shaders and input layout, an NVRHI framebuffer's formats, its states.
    struct RawGraphicsPipelineDesc
    {
        nvrhi::ShaderHandle vertexShader;
        nvrhi::ShaderHandle pixelShader;
        nvrhi::InputLayoutHandle inputLayout;
        nvrhi::FramebufferInfoEx framebufferInfo;
        nvrhi::RasterCullMode cullMode = nvrhi::RasterCullMode::Back;
        bool frontCounterClockwise = false;
        bool depthTest = false;
        bool depthWrite = false;
        nvrhi::ComparisonFunc depthFunc = nvrhi::ComparisonFunc::Less;
    };

    // The Vulkan objects a raw pipeline owns, destroyed (once the GPU is done) with it.
    struct RawPipelineObjects
    {
        App* app = nullptr;
#if DONUT_WITH_VULKAN
        std::vector<VkDescriptorSetLayout> setLayouts;
        VkPipelineLayout pipelineLayout = VK_NULL_HANDLE;
        VkPipeline pipeline = VK_NULL_HANDLE;
#endif

        ~RawPipelineObjects()
        {
#if DONUT_WITH_VULKAN
            if (setLayouts.empty() && pipelineLayout == VK_NULL_HANDLE && pipeline == VK_NULL_HANDLE)
                return;
            nvrhi::IDevice* device = app->device();
            WaitForIdleSynchronized(device);
            VkDevice vkDevice = device->getNativeObject(nvrhi::ObjectTypes::VK_Device);
            if (pipeline != VK_NULL_HANDLE)
                VULKAN_HPP_DEFAULT_DISPATCHER.vkDestroyPipeline(vkDevice, pipeline, nullptr);
            if (pipelineLayout != VK_NULL_HANDLE)
                VULKAN_HPP_DEFAULT_DISPATCHER.vkDestroyPipelineLayout(vkDevice, pipelineLayout, nullptr);
            for (VkDescriptorSetLayout setLayout : setLayouts)
                VULKAN_HPP_DEFAULT_DISPATCHER.vkDestroyDescriptorSetLayout(vkDevice, setLayout, nullptr);
#endif
        }
    };

    // An indexed draw of a raw pipeline's pass: its buffers.
    struct RawDraw
    {
        nvrhi::BufferHandle vertexBuffer;
        nvrhi::BufferHandle indexBuffer;
        uint32_t indexCount = 0;
    };

    // A descriptor written for a binding (pushed, or into a descriptor buffer): the resources it
    // points at.
    struct RawDescriptor
    {
        int binding = 0;
        int type = 0;
        nvrhi::BufferHandle buffer;
        nvrhi::TextureHandle texture;
        nvrhi::SamplerHandle sampler;
    };

    // A graphics pipeline whose descriptors are pushed into the command buffer with each draw
    // (Donut_CreatePushDescriptorPipeline): Vulkan's VK_KHR_push_descriptor, which NVRHI doesn't
    // have, so the pipeline, its layout (one set, created with the push descriptor flag) and its
    // draws are raw Vulkan, recorded into NVRHI's command buffer inside a dynamic rendering scope of
    // their own on an NVRHI framebuffer.
    struct PushDescriptorPipeline
    {
        RawPipelineObjects objects;
        RawGraphicsPipelineDesc desc;
        std::vector<RawBinding> bindings;
        // An indexed draw between Donut_BeginPushDescriptorPass and Donut_EndPushDescriptorPass:
        // the descriptors it pushes.
        struct Draw : RawDraw
        {
            std::vector<RawDescriptor> descriptors;
        };
        // The pass being recorded: its command list and framebuffer, the descriptors pushed so far
        // (by binding: a push replaces those bindings and leaves the others), its draws.
        nvrhi::CommandListHandle commandList;
        nvrhi::FramebufferHandle framebuffer;
        std::map<int, RawDescriptor> pushed;
        std::vector<Draw> draws;
    };

    // A buffer of descriptors (Donut_CreateDescriptorBuffer): Vulkan's VK_EXT_descriptor_buffer,
    // a raw buffer (NVRHI's can't have the descriptor buffer usages) in host-visible memory, mapped,
    // the descriptors written into it by the CPU (vkGetDescriptorEXT), with the resources they point
    // at, which a pass's barriers cover.
    struct DescriptorBuffer
    {
        App* app = nullptr;
        size_t byteSize = 0;
        bool samplers = false;
        std::vector<RawDescriptor> descriptors;
#if DONUT_WITH_VULKAN
        VkBuffer buffer = VK_NULL_HANDLE;
        VkDeviceMemory memory = VK_NULL_HANDLE;
        uint8_t* mapped = nullptr;
        VkDeviceAddress address = 0;
#endif

        ~DescriptorBuffer()
        {
#if DONUT_WITH_VULKAN
            if (buffer == VK_NULL_HANDLE && memory == VK_NULL_HANDLE)
                return;
            nvrhi::IDevice* device = app->device();
            WaitForIdleSynchronized(device);
            VkDevice vkDevice = device->getNativeObject(nvrhi::ObjectTypes::VK_Device);
            if (buffer != VK_NULL_HANDLE)
                VULKAN_HPP_DEFAULT_DISPATCHER.vkDestroyBuffer(vkDevice, buffer, nullptr);
            if (memory != VK_NULL_HANDLE)
                VULKAN_HPP_DEFAULT_DISPATCHER.vkFreeMemory(vkDevice, memory, nullptr);
#endif
        }
    };

    // A graphics pipeline whose descriptor sets live in descriptor buffers
    // (Donut_CreateDescriptorBufferPipeline): its set layouts (one binding each, binding 0) made for
    // descriptor buffers, the pipeline made for them; raw Vulkan in NVRHI's command buffer like
    // PushDescriptorPipeline.
    struct DescriptorBufferPipeline
    {
        RawPipelineObjects objects;
        RawGraphicsPipelineDesc desc;
        // The sets' bindings, and once built each set's size in a descriptor buffer (aligned to
        // descriptorBufferOffsetAlignment) and its binding's offset in it.
        std::vector<RawBinding> sets;
        std::vector<uint64_t> setSizes;
        std::vector<uint64_t> bindingOffsets;
        // An indexed draw between Donut_BeginDescriptorBufferPass and Donut_EndDescriptorBufferPass:
        // each set's descriptor buffer (index into the bound ones) and offset in it.
        struct Draw : RawDraw
        {
            std::vector<std::pair<int, uint64_t>> setOffsets;
        };
        // The pass being recorded: its command list and framebuffer, the descriptor buffers bound,
        // each set's buffer and offset so far, its draws.
        nvrhi::CommandListHandle commandList;
        nvrhi::FramebufferHandle framebuffer;
        std::vector<std::shared_ptr<DescriptorBuffer>> boundBuffers;
        std::vector<std::pair<int, uint64_t>> setOffsets;
        std::vector<Draw> draws;
    };

    // Timestamps of several time domains sampled together (Donut_CreateCalibratedTimestamps).
    struct CalibratedTimestamps
    {
        App* app = nullptr;
        nvrhi::GraphicsAPI api = nvrhi::GraphicsAPI::D3D12;
        // VkTimeDomainEXT values, and the last sample's timestamp of each.
        std::vector<int> domains;
        std::vector<uint64_t> timestamps;
        uint64_t maxDeviation = 0;
    };

#if DONUT_WITH_DX12
    // A D3D12 work graph program (Donut_CreateD3D12WorkGraph) and its backing memory.
    struct D3D12WorkGraph
    {
        Microsoft::WRL::ComPtr<ID3D12StateObject> stateObject;
        D3D12_PROGRAM_IDENTIFIER programIdentifier = {};
        // Null if the graph needs none.
        nvrhi::BufferHandle backingMemory;
    };

    // A ray tracing pipeline whose state object comes from a DXIL library's own subobjects (its
    // root signatures, hit groups, shader and pipeline configs), driven through D3D12 directly
    // (Donut_CreateD3D12LibraryRtPipeline): its global root signature, its shader table, a block of
    // descriptors in NVRHI's shader-visible heap, and the root arguments of its dispatches.
    struct D3D12LibraryRtPipeline
    {
        Microsoft::WRL::ComPtr<ID3D12StateObject> stateObject;
        Microsoft::WRL::ComPtr<ID3D12RootSignature> globalRootSignature;
        // Ray generation, miss and hit group records, in an upload heap.
        Microsoft::WRL::ComPtr<ID3D12Resource> shaderTable;
        D3D12_DISPATCH_RAYS_DESC dispatchDesc = {};

        // The descriptors' block in NVRHI's heap of SRVs, UAVs and CBVs, and the resources their
        // views are of (with the state the shaders need them in).
        nvrhi::d3d12::IDescriptorHeap* descriptorHeap = nullptr;
        nvrhi::d3d12::IDescriptorHeap* samplerHeap = nullptr;
        nvrhi::d3d12::DescriptorIndex firstDescriptor = 0;
        uint32_t descriptorCount = 0;
        std::vector<nvrhi::TextureHandle> uavTextures;
        std::vector<nvrhi::TextureHandle> srvTextures;
        std::vector<nvrhi::BufferHandle> srvBuffers;

        // The global root signature's parameters, by index.
        struct RootParameter
        {
            enum class Type { None, DescriptorTable, AccelStruct, ConstantBuffer } type = Type::None;
            uint32_t descriptorOffset = 0;
            nvrhi::rt::AccelStructHandle accelStruct;
            nvrhi::BufferHandle buffer;
        };
        std::vector<RootParameter> rootParameters;

        ~D3D12LibraryRtPipeline()
        {
            if (descriptorHeap && descriptorCount > 0)
                descriptorHeap->releaseDescriptors(firstDescriptor, descriptorCount);
        }
    };

    // Writes a view into the pipeline's block of descriptors: NVRHI's CPU-side heap and its
    // shader-visible copy.
    template <typename Write>
    void WriteD3D12LibraryRtDescriptor(D3D12LibraryRtPipeline* pipeline, int index, Write write)
    {
        const nvrhi::d3d12::DescriptorIndex descriptor = pipeline->firstDescriptor + static_cast<uint32_t>(index);
        write(pipeline->descriptorHeap->getCpuHandle(descriptor));
        write(pipeline->descriptorHeap->getCpuHandleShaderVisible(descriptor));
    }

    D3D12LibraryRtPipeline::RootParameter& D3D12LibraryRtRootParameter(D3D12LibraryRtPipeline* pipeline, int rootParameter)
    {
        if (pipeline->rootParameters.size() <= size_t(rootParameter))
            pipeline->rootParameters.resize(size_t(rootParameter) + 1);
        return pipeline->rootParameters[size_t(rootParameter)];
    }

    // Builds a library pipeline's shader table: a ray generation record (with rayGenArgsSize bytes
    // of local root arguments, if any), a miss record, and one hit group record per entry of
    // hitIdentifiers, each with hitArgsSize bytes from hitArgs (hitArgsSize apart). Records are
    // 32-byte aligned, tables 64-byte aligned, in an upload heap. Returns false (after logging why)
    // on failure.
    bool BuildD3D12LibraryRtShaderTable(App* app, D3D12LibraryRtPipeline* pipeline, const void* rayGenIdentifier, const void* rayGenArgs,
        int rayGenArgsSize, const void* missIdentifier, const std::vector<const void*>& hitIdentifiers, const void* hitArgs, int hitArgsSize)
    {
        auto alignUp = [](UINT64 size, UINT64 alignment) { return (size + alignment - 1) & ~(alignment - 1); };
        const UINT64 rayGenRecordSize = alignUp(D3D12_SHADER_IDENTIFIER_SIZE_IN_BYTES + UINT64(rayGenArgsSize), D3D12_RAYTRACING_SHADER_RECORD_BYTE_ALIGNMENT);
        const UINT64 hitRecordSize = alignUp(D3D12_SHADER_IDENTIFIER_SIZE_IN_BYTES + UINT64(hitArgsSize), D3D12_RAYTRACING_SHADER_RECORD_BYTE_ALIGNMENT);
        const UINT64 missOffset = alignUp(rayGenRecordSize, D3D12_RAYTRACING_SHADER_TABLE_BYTE_ALIGNMENT);
        const UINT64 hitOffset = missOffset + alignUp(D3D12_SHADER_IDENTIFIER_SIZE_IN_BYTES, D3D12_RAYTRACING_SHADER_TABLE_BYTE_ALIGNMENT);
        const UINT64 size = hitOffset + hitRecordSize * std::max<UINT64>(hitIdentifiers.size(), 1);

        ID3D12Device* d3dDevice = app->device()->getNativeObject(nvrhi::ObjectTypes::D3D12_Device);
        const CD3DX12_HEAP_PROPERTIES uploadHeap(D3D12_HEAP_TYPE_UPLOAD);
        const CD3DX12_RESOURCE_DESC bufferDesc = CD3DX12_RESOURCE_DESC::Buffer(size);
        Microsoft::WRL::ComPtr<ID3D12Resource> shaderTable;
        if (FAILED(d3dDevice->CreateCommittedResource(&uploadHeap, D3D12_HEAP_FLAG_NONE, &bufferDesc,
            D3D12_RESOURCE_STATE_GENERIC_READ, nullptr, IID_PPV_ARGS(&shaderTable))))
        {
            donut::log::error("Cannot create the shader table");
            return false;
        }
        uint8_t* mapped = nullptr;
        const CD3DX12_RANGE noRead(0, 0);
        if (FAILED(shaderTable->Map(0, &noRead, reinterpret_cast<void**>(&mapped))))
            return false;
        memset(mapped, 0, size_t(size));
        memcpy(mapped, rayGenIdentifier, D3D12_SHADER_IDENTIFIER_SIZE_IN_BYTES);
        if (rayGenArgsSize > 0 && rayGenArgs)
            memcpy(mapped + D3D12_SHADER_IDENTIFIER_SIZE_IN_BYTES, rayGenArgs, size_t(rayGenArgsSize));
        memcpy(mapped + missOffset, missIdentifier, D3D12_SHADER_IDENTIFIER_SIZE_IN_BYTES);
        for (size_t i = 0; i < hitIdentifiers.size(); i++)
        {
            uint8_t* record = mapped + hitOffset + hitRecordSize * i;
            memcpy(record, hitIdentifiers[i], D3D12_SHADER_IDENTIFIER_SIZE_IN_BYTES);
            if (hitArgsSize > 0)
                memcpy(record + D3D12_SHADER_IDENTIFIER_SIZE_IN_BYTES, static_cast<const uint8_t*>(hitArgs) + size_t(hitArgsSize) * i, size_t(hitArgsSize));
        }
        shaderTable->Unmap(0, nullptr);

        const D3D12_GPU_VIRTUAL_ADDRESS base = shaderTable->GetGPUVirtualAddress();
        D3D12_DISPATCH_RAYS_DESC& desc = pipeline->dispatchDesc;
        desc.RayGenerationShaderRecord.StartAddress = base;
        desc.RayGenerationShaderRecord.SizeInBytes = rayGenRecordSize;
        desc.MissShaderTable.StartAddress = base + missOffset;
        desc.MissShaderTable.SizeInBytes = D3D12_SHADER_IDENTIFIER_SIZE_IN_BYTES;
        desc.MissShaderTable.StrideInBytes = D3D12_SHADER_IDENTIFIER_SIZE_IN_BYTES;
        desc.HitGroupTable.StartAddress = base + hitOffset;
        desc.HitGroupTable.SizeInBytes = hitRecordSize * hitIdentifiers.size();
        desc.HitGroupTable.StrideInBytes = hitRecordSize;
        pipeline->shaderTable = shaderTable;
        return true;
    }

    // A D3D12 generic program (Donut_CreateD3D12GenericProgram): a graphics pipeline made as an
    // executable state object, and what adding another program to it needs.
    struct D3D12GenericProgram
    {
        Microsoft::WRL::ComPtr<ID3D12StateObject> stateObject;
        D3D12_PROGRAM_IDENTIFIER programIdentifier = {};
        Microsoft::WRL::ComPtr<ID3D12RootSignature> rootSignature;
        std::wstring vertexExport;
        // The input layout's semantic names, which inputElements point to.
        std::vector<std::string> semanticNames;
        std::vector<D3D12_INPUT_ELEMENT_DESC> inputElements;
        std::vector<DXGI_FORMAT> renderTargetFormats;
    };
    // The subobjects every generic program here is made of, besides its shaders: the input layout,
    // the global root signature (the pipeline's), the primitive topology (triangles) and the
    // render target formats (the pipeline's framebuffer's). Added to stateObjectDesc.
    struct D3D12GenericProgramSubobjects
    {
        CD3DX12_INPUT_LAYOUT_SUBOBJECT* inputLayout = nullptr;
        CD3DX12_PRIMITIVE_TOPOLOGY_SUBOBJECT* primitiveTopology = nullptr;
        CD3DX12_RENDER_TARGET_FORMATS_SUBOBJECT* renderTargetFormats = nullptr;
    };

    D3D12GenericProgramSubobjects AddD3D12GenericProgramSubobjects(CD3DX12_STATE_OBJECT_DESC& stateObjectDesc, const D3D12GenericProgram& program)
    {
        D3D12GenericProgramSubobjects subobjects;
        // Optional: lets programs be added to the state object later (Donut_AddD3D12GenericProgram).
        auto* config = stateObjectDesc.CreateSubobject<CD3DX12_STATE_OBJECT_CONFIG_SUBOBJECT>();
        config->SetFlags(D3D12_STATE_OBJECT_FLAG_ALLOW_STATE_OBJECT_ADDITIONS);
        subobjects.inputLayout = stateObjectDesc.CreateSubobject<CD3DX12_INPUT_LAYOUT_SUBOBJECT>();
        for (const D3D12_INPUT_ELEMENT_DESC& element : program.inputElements)
            subobjects.inputLayout->AddInputLayoutElementDesc(element);
        auto* rootSignature = stateObjectDesc.CreateSubobject<CD3DX12_GLOBAL_ROOT_SIGNATURE_SUBOBJECT>();
        rootSignature->SetRootSignature(program.rootSignature.Get());
        subobjects.primitiveTopology = stateObjectDesc.CreateSubobject<CD3DX12_PRIMITIVE_TOPOLOGY_SUBOBJECT>();
        subobjects.primitiveTopology->SetPrimitiveTopologyType(D3D12_PRIMITIVE_TOPOLOGY_TYPE_TRIANGLE);
        subobjects.renderTargetFormats = stateObjectDesc.CreateSubobject<CD3DX12_RENDER_TARGET_FORMATS_SUBOBJECT>();
        subobjects.renderTargetFormats->SetNumRenderTargets(static_cast<UINT>(program.renderTargetFormats.size()));
        for (size_t i = 0; i < program.renderTargetFormats.size(); i++)
            subobjects.renderTargetFormats->SetRenderTargetFormat(static_cast<UINT>(i), program.renderTargetFormats[i]);
        return subobjects;
    }

    // The program pixelExport and the vertex shader export of `program`, made of the subobjects.
    void AddD3D12GenericProgramSubobject(CD3DX12_STATE_OBJECT_DESC& stateObjectDesc, const D3D12GenericProgram& program,
        const D3D12GenericProgramSubobjects& subobjects, const std::wstring& programName, const std::wstring& pixelExport)
    {
        auto* genericProgram = stateObjectDesc.CreateSubobject<CD3DX12_GENERIC_PROGRAM_SUBOBJECT>();
        genericProgram->SetProgramName(programName.c_str());
        genericProgram->AddExport(program.vertexExport.c_str());
        genericProgram->AddExport(pixelExport.c_str());
        // Root signatures are associated with shader exports, not programs: the state object's one
        // root signature is the default for all of them.
        genericProgram->AddSubobject(*subobjects.inputLayout);
        genericProgram->AddSubobject(*subobjects.primitiveTopology);
        genericProgram->AddSubobject(*subobjects.renderTargetFormats);
    }

    std::wstring Widen(const char* text)
    {
        const int length = MultiByteToWideChar(CP_UTF8, 0, text, -1, nullptr, 0);
        std::wstring wide(length > 0 ? length - 1 : 0, L'\0');
        if (length > 1)
            MultiByteToWideChar(CP_UTF8, 0, text, -1, wide.data(), length);
        return wide;
    }
#endif
}

namespace
{
    // Bits of Donut_GetIndirectDrawSupport.
    enum IndirectDrawSupport
    {
        IndirectDraw_MultiDraw = 1, // one indirect draw call issues several draws
        IndirectDraw_FirstInstance = 2, // indirect draws can start at an instance other than 0
        IndirectDraw_BufferDeviceAddress = 4, // shaders can write buffers through their addresses (Vulkan)
        IndirectDraw_Count = 8, // indirect draws can take their count from a buffer
    };

    // Donut_GetShaderExecutionReordering's values.
    enum ShaderExecutionReordering
    {
        ShaderExecutionReordering_None = 0,
        ShaderExecutionReordering_HitObjects = 1, // hit objects, reordering perhaps a no-op
        ShaderExecutionReordering_Reorders = 2, // and the GPU says it reorders
    };

    // Bits of Donut_GetAdvancedBlendOperations: what Vulkan's VK_EXT_blend_operation_advanced has
    // (BlendState::advancedBlendOp), with coherent operations (no barriers between draws).
    enum AdvancedBlend
    {
        AdvancedBlend_Available = 1, // the blend equation advanced operations, at least
        AdvancedBlend_AllOperations = 2, // all of them (advancedBlendAllOperations)
        AdvancedBlend_NonPremultipliedSrc = 4, // sources that aren't premultiplied by their alpha
        AdvancedBlend_NonPremultipliedDst = 8, // destinations that aren't either
        AdvancedBlend_CorrelatedOverlap = 16, // correlated overlap
    };

    // Bits of Donut_GetLineRasterizationModes: the line rasterization modes pipelines can have
    // (RasterState::lineRasterizationMode), plain and stippled.
    enum LineRasterization
    {
        LineRasterization_Rectangular = 1,
        LineRasterization_Bresenham = 2,
        LineRasterization_Smooth = 4,
        LineRasterization_StippledRectangular = 8,
        LineRasterization_StippledBresenham = 16,
        LineRasterization_StippledSmooth = 32,
    };

    // Bits of Donut_GetComputeShaderDerivatives: compute shaders can take derivatives (ddx, ddy,
    // implicit-LOD samples; shader model 6.6) with their threads in...
    enum ComputeDerivatives
    {
        ComputeDerivatives_Quads = 1, // quads of 2 x 2 (thread groups of an even width and height)
        ComputeDerivatives_Linear = 2, // 4 consecutive threads (one-dimensional thread groups)
    };

#if DONUT_WITH_VULKAN
    // The physical device a Vulkan device manager picked: a protected member, reached through a
    // pointer to member named from a derived class.
    struct DeviceManagerVKAccess : DeviceManager_VK
    {
        static vk::PhysicalDevice PhysicalDevice(DeviceManager_VK* deviceManager)
        {
            return deviceManager->*(&DeviceManagerVKAccess::m_VulkanPhysicalDevice);
        }

        static int GraphicsQueueFamily(DeviceManager_VK* deviceManager)
        {
            return deviceManager->*(&DeviceManagerVKAccess::m_GraphicsQueueFamily);
        }

        static vk::SurfaceKHR WindowSurface(DeviceManager_VK* deviceManager)
        {
            return deviceManager->*(&DeviceManagerVKAccess::m_WindowSurface);
        }
    };

    // The validation layer's messages from shaders' printf (the message ID names of its versions:
    // VVL-DEBUG-PRINTF, older WARNING-DEBUG-PRINTF and UNASSIGNED-DEBUG-PRINTF), kept for
    // Donut_UpdateShaderPrintfOutput; the layer's other messages go to its own log.
    VKAPI_ATTR VkBool32 VKAPI_CALL ShaderPrintfCallback(VkDebugUtilsMessageSeverityFlagBitsEXT severity,
        VkDebugUtilsMessageTypeFlagsEXT types, const VkDebugUtilsMessengerCallbackDataEXT* data, void* userData)
    {
        const char* idName = data->pMessageIdName ? data->pMessageIdName : "";
        if (strcmp(idName, "VVL-DEBUG-PRINTF") != 0 && strcmp(idName, "WARNING-DEBUG-PRINTF") != 0
            && strcmp(idName, "UNASSIGNED-DEBUG-PRINTF") != 0)
            return VK_FALSE;
        App* app = static_cast<App*>(userData);
        std::lock_guard<std::mutex> lock(app->printfMutex);
        app->printfReceived.emplace_back(data->pMessage ? data->pMessage : "");
        return VK_FALSE;
    }

    // Shader printf on a Vulkan app created with AppOption_ShaderPrintf: where the validation
    // layer, VK_EXT_debug_utils and non-semantic shader instructions (VK_KHR_shader_non_semantic_info
    // or Vulkan 1.3) were there, a messenger for the layer's informational messages.
    void CreateShaderPrintfMessenger(App* app)
    {
        // DeviceManager's public interface (DeviceManager_VK's overrides are protected).
        DeviceManager* deviceManager = app->deviceManager.get();
        if (!deviceManager->IsVulkanLayerEnabled("VK_LAYER_KHRONOS_validation"))
        {
            donut::log::warning("Shader printf needs the Vulkan validation layer (VK_LAYER_KHRONOS_validation, in the Vulkan SDK)");
            return;
        }
        VkPhysicalDeviceProperties properties{};
        VULKAN_HPP_DEFAULT_DISPATCHER.vkGetPhysicalDeviceProperties(
            DeviceManagerVKAccess::PhysicalDevice(static_cast<DeviceManager_VK*>(deviceManager)), &properties);
        if (!deviceManager->IsVulkanInstanceExtensionEnabled(VK_EXT_DEBUG_UTILS_EXTENSION_NAME)
            || (!deviceManager->IsVulkanDeviceExtensionEnabled(VK_KHR_SHADER_NON_SEMANTIC_INFO_EXTENSION_NAME)
                && properties.apiVersion < VK_API_VERSION_1_3))
            return;
        VkDebugUtilsMessengerCreateInfoEXT info{ VK_STRUCTURE_TYPE_DEBUG_UTILS_MESSENGER_CREATE_INFO_EXT };
        info.messageSeverity = VK_DEBUG_UTILS_MESSAGE_SEVERITY_INFO_BIT_EXT;
        info.messageType = VK_DEBUG_UTILS_MESSAGE_TYPE_VALIDATION_BIT_EXT;
        info.pfnUserCallback = ShaderPrintfCallback;
        info.pUserData = app;
        VkDebugUtilsMessengerEXT messenger = VK_NULL_HANDLE;
        if (VULKAN_HPP_DEFAULT_DISPATCHER.vkCreateDebugUtilsMessengerEXT(
                app->device()->getNativeObject(nvrhi::ObjectTypes::VK_Instance), &info, nullptr, &messenger) == VK_SUCCESS)
            app->printfMessenger = vkHandleBits(messenger);
    }

    // The core features of a Vulkan device that Donut's device manager leaves off and the examples
    // need (indirect draws, pixel shader stores), and what that makes of them.
    struct VulkanCoreFeatures
    {
        // What the device is created with (its VkDeviceCreateInfo points here).
        VkPhysicalDeviceFeatures features{};
        // IndirectDrawSupport bits.
        int support = 0;
        // Chained into the device's creation when VK_EXT_conditional_rendering is enabled.
        VkPhysicalDeviceConditionalRenderingFeaturesEXT conditionalRendering{
            VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_CONDITIONAL_RENDERING_FEATURES_EXT };
        // Chained into the device's creation when VK_EXT_host_image_copy is enabled.
        VkPhysicalDeviceHostImageCopyFeaturesEXT hostImageCopy{
            VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_HOST_IMAGE_COPY_FEATURES_EXT };
        // Chained into the device's creation when VK_EXT_descriptor_buffer is enabled.
        VkPhysicalDeviceDescriptorBufferFeaturesEXT descriptorBuffer{
            VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_DESCRIPTOR_BUFFER_FEATURES_EXT };
        // Fragment shader pixel interlock (rasterizer ordered views), enabled.
        bool fragmentShaderPixelInterlock = false;
        // Fragment shader barycentrics, enabled.
        bool fragmentShaderBarycentric = false;
        // 16-bit floats and integers in shaders and storage buffers, enabled.
        bool native16Bit = false;
        // With 16-bit values in push constants and uniform buffers too.
        bool native16BitConstants = false;
        // Chained into the device's creation when VK_KHR_compute_shader_derivatives is enabled.
        VkPhysicalDeviceComputeShaderDerivativesFeaturesKHR computeShaderDerivatives{
            VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_COMPUTE_SHADER_DERIVATIVES_FEATURES_KHR };
        // Chained into the device's creation when VK_NV_ray_tracing_invocation_reorder is enabled.
        VkPhysicalDeviceRayTracingInvocationReorderFeaturesNV invocationReorder{
            VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_RAY_TRACING_INVOCATION_REORDER_FEATURES_NV };
        // Chained into the device's creation when VK_EXT_blend_operation_advanced is enabled.
        VkPhysicalDeviceBlendOperationAdvancedFeaturesEXT blendOperationAdvanced{
            VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_BLEND_OPERATION_ADVANCED_FEATURES_EXT };
        // Chained when VK_KHR_shader_quad_control and VK_KHR_shader_maximal_reconvergence (which it
        // needs) are both enabled.
        VkPhysicalDeviceShaderQuadControlFeaturesKHR quadControl{
            VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_SHADER_QUAD_CONTROL_FEATURES_KHR };
        VkPhysicalDeviceShaderMaximalReconvergenceFeaturesKHR maximalReconvergence{
            VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_SHADER_MAXIMAL_RECONVERGENCE_FEATURES_KHR };
        // Chained into the device's creation when VK_EXT_line_rasterization is enabled.
        VkPhysicalDeviceLineRasterizationFeaturesEXT lineRasterization{
            VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_LINE_RASTERIZATION_FEATURES_EXT };
        // Chained into the device's creation when VK_EXT_opacity_micromap is enabled.
        VkPhysicalDeviceOpacityMicromapFeaturesEXT opacityMicromap{
            VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_OPACITY_MICROMAP_FEATURES_EXT };
        // Chained into the device's creation when VK_NV_partitioned_acceleration_structure is enabled.
        VkPhysicalDevicePartitionedAccelerationStructureFeaturesNV partitionedAccelerationStructure{
            VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_PARTITIONED_ACCELERATION_STRUCTURE_FEATURES_NV };
        // Chained into the device's creation when VK_NV_cooperative_vector is enabled.
        VkPhysicalDeviceCooperativeVectorFeaturesNV cooperativeVector{
            VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_COOPERATIVE_VECTOR_FEATURES_NV };
    };

    // Device creation callback: enables multi-draw indirect, a first instance in indirect draws,
    // dynamically uniform indexing of sampled image arrays, stores and atomics in pixel shaders,
    // sparse 2D images with residency queries in shaders, pipeline statistics queries, conditional
    // rendering, fragment shader pixel interlock and fragment shader barycentrics (with their
    // extensions), 16-bit floats in shaders and 16-bit values in uniform buffers and push constants,
    // derivatives in compute shaders (with its extension), logic operations, shader execution
    // reordering, coherent advanced blend operations, shader quad control and line rasterization
    // modes (with their extensions), wide lines, clip and cull distances, and sample-rate shading, when
    // the GPU has them.
    void EnableCoreFeatures(DeviceManager_VK* deviceManager, VkDeviceCreateInfo& info, VulkanCoreFeatures& result)
    {
        VkPhysicalDeviceFeatures available{};
        VULKAN_HPP_DEFAULT_DISPATCHER.vkGetPhysicalDeviceFeatures(
            DeviceManagerVKAccess::PhysicalDevice(deviceManager), &available);

        VkPhysicalDeviceFeatures& features = result.features;
        features = info.pEnabledFeatures ? *info.pEnabledFeatures : VkPhysicalDeviceFeatures{};
        features.multiDrawIndirect = available.multiDrawIndirect;
        features.drawIndirectFirstInstance = available.drawIndirectFirstInstance;
        features.shaderSampledImageArrayDynamicIndexing = available.shaderSampledImageArrayDynamicIndexing;
        features.fragmentStoresAndAtomics = available.fragmentStoresAndAtomics;
        // Also for vertex shaders: the validation layer's shader printf (AppOption_ShaderPrintf)
        // writes its output to a buffer from instrumented shaders of every stage.
        features.vertexPipelineStoresAndAtomics = available.vertexPipelineStoresAndAtomics;
        // Sample-frequency interpolation (HLSL's sample qualifier, which declares SPIR-V's
        // SampleRateShading even at one sample a pixel; raytracing_mini_engine's MiniEngine shaders).
        features.sampleRateShading = available.sampleRateShading;
        features.sparseBinding = available.sparseBinding;
        features.sparseResidencyImage2D = available.sparseResidencyImage2D;
        features.shaderResourceResidency = available.shaderResourceResidency;
        features.pipelineStatisticsQuery = available.pipelineStatisticsQuery;
        features.logicOp = available.logicOp;
        // Render targets blended or written each their own way (color_write_enable's write masks).
        features.independentBlend = available.independentBlend;
        features.depthBounds = available.depthBounds;
        features.wideLines = available.wideLines;
        // SV_ClipDistance and SV_CullDistance.
        features.shaderClipDistance = available.shaderClipDistance;
        features.shaderCullDistance = available.shaderCullDistance;
        // Several viewports per draw (SV_ViewportArrayIndex from geometry shaders).
        features.multiViewport = available.multiViewport;
        info.pEnabledFeatures = &features;

        result.support = (features.multiDrawIndirect ? IndirectDraw_MultiDraw : 0)
            | (features.drawIndirectFirstInstance ? IndirectDraw_FirstInstance : 0);
        for (auto* next = static_cast<const VkBaseInStructure*>(info.pNext); next; next = next->pNext)
        {
            if (next->sType == VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_VULKAN_1_2_FEATURES
                && reinterpret_cast<const VkPhysicalDeviceVulkan12Features*>(next)->bufferDeviceAddress)
                result.support |= IndirectDraw_BufferDeviceAddress;
        }

        // Donut chains the Vulkan 1.1 and 1.2 features, with 16-bit storage buffer access and
        // 16-bit integers on (and its own chain: VkPhysicalDeviceFeatures2 doesn't take 1.x structs
        // from other chains, so query them alone).
        VkPhysicalDeviceVulkan11Features available11{ VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_VULKAN_1_1_FEATURES };
        VkPhysicalDeviceVulkan12Features available12{ VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_VULKAN_1_2_FEATURES };
        {
            available11.pNext = &available12;
            VkPhysicalDeviceFeatures2 features2{ VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_FEATURES_2 };
            features2.pNext = &available11;
            VULKAN_HPP_DEFAULT_DISPATCHER.vkGetPhysicalDeviceFeatures2(
                DeviceManagerVKAccess::PhysicalDevice(deviceManager), &features2);
        }
        VkPhysicalDeviceVulkan11Features* features11 = nullptr;
        VkPhysicalDeviceVulkan12Features* features12 = nullptr;
        for (auto* next = static_cast<const VkBaseInStructure*>(info.pNext); next; next = next->pNext)
        {
            if (next->sType == VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_VULKAN_1_1_FEATURES)
                features11 = reinterpret_cast<VkPhysicalDeviceVulkan11Features*>(const_cast<VkBaseInStructure*>(next));
            else if (next->sType == VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_VULKAN_1_2_FEATURES)
                features12 = reinterpret_cast<VkPhysicalDeviceVulkan12Features*>(const_cast<VkBaseInStructure*>(next));
        }
        if (features12)
        {
            // What the validation layer's shader printf (AppOption_ShaderPrintf) instruments shaders
            // with; it would otherwise force them on, with a warning each.
            features12->vulkanMemoryModel = available12.vulkanMemoryModel;
            features12->vulkanMemoryModelDeviceScope = available12.vulkanMemoryModelDeviceScope;
            features12->storageBuffer8BitAccess = available12.storageBuffer8BitAccess;
            features12->shaderInt8 = available12.shaderInt8; // since Vulkan SDK 1.4.363's layer
            // Indirect draws with their count in a buffer (Donut_DrawIndexedIndirectCount).
            features12->drawIndirectCount = available12.drawIndirectCount;
            if (features12->drawIndirectCount)
                result.support |= IndirectDraw_Count;
        }
        if (features11 && features12)
        {
            features12->shaderFloat16 = available12.shaderFloat16;
            features11->uniformAndStorageBuffer16BitAccess = available11.uniformAndStorageBuffer16BitAccess;
            features11->storagePushConstant16 = available11.storagePushConstant16;
            result.native16Bit = features.shaderInt16 && features12->shaderFloat16 && features11->storageBuffer16BitAccess;
            result.native16BitConstants = result.native16Bit && features11->uniformAndStorageBuffer16BitAccess
                && features11->storagePushConstant16;
        }

        // Out-of-bounds image accesses as on D3D (reads return zero, writes are dropped), for
        // shaders written against D3D's rules (the ATG samples' SSAO dispatches past the edges):
        // Vulkan 1.3's robustImageAccess, in the 1.3 features Donut chains.
        for (auto* next = static_cast<const VkBaseInStructure*>(info.pNext); next; next = next->pNext)
        {
            if (next->sType == VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_VULKAN_1_3_FEATURES)
            {
                VkPhysicalDeviceVulkan13Features available13{ VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_VULKAN_1_3_FEATURES };
                VkPhysicalDeviceFeatures2 features2{ VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_FEATURES_2 };
                features2.pNext = &available13;
                VULKAN_HPP_DEFAULT_DISPATCHER.vkGetPhysicalDeviceFeatures2(
                    DeviceManagerVKAccess::PhysicalDevice(deviceManager), &features2);
                reinterpret_cast<VkPhysicalDeviceVulkan13Features*>(const_cast<VkBaseInStructure*>(next))->robustImageAccess =
                    available13.robustImageAccess;
            }
        }

        // Donut chains the interlock and barycentric features itself with their extensions, the
        // features on: keep them to what the GPU has.
        for (auto* next = static_cast<const VkBaseInStructure*>(info.pNext); next; next = next->pNext)
        {
            if (next->sType == VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_FRAGMENT_SHADER_INTERLOCK_FEATURES_EXT)
            {
                VkPhysicalDeviceFragmentShaderInterlockFeaturesEXT available2{
                    VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_FRAGMENT_SHADER_INTERLOCK_FEATURES_EXT };
                VkPhysicalDeviceFeatures2 features2{ VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_FEATURES_2 };
                features2.pNext = &available2;
                VULKAN_HPP_DEFAULT_DISPATCHER.vkGetPhysicalDeviceFeatures2(
                    DeviceManagerVKAccess::PhysicalDevice(deviceManager), &features2);
                auto* interlock = reinterpret_cast<VkPhysicalDeviceFragmentShaderInterlockFeaturesEXT*>(const_cast<VkBaseInStructure*>(next));
                interlock->fragmentShaderPixelInterlock = available2.fragmentShaderPixelInterlock;
                result.fragmentShaderPixelInterlock = available2.fragmentShaderPixelInterlock == VK_TRUE;
            }
            else if (next->sType == VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_FRAGMENT_SHADER_BARYCENTRIC_FEATURES_KHR)
            {
                VkPhysicalDeviceFragmentShaderBarycentricFeaturesKHR available2{
                    VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_FRAGMENT_SHADER_BARYCENTRIC_FEATURES_KHR };
                VkPhysicalDeviceFeatures2 features2{ VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_FEATURES_2 };
                features2.pNext = &available2;
                VULKAN_HPP_DEFAULT_DISPATCHER.vkGetPhysicalDeviceFeatures2(
                    DeviceManagerVKAccess::PhysicalDevice(deviceManager), &features2);
                auto* barycentric = reinterpret_cast<VkPhysicalDeviceFragmentShaderBarycentricFeaturesKHR*>(const_cast<VkBaseInStructure*>(next));
                barycentric->fragmentShaderBarycentric = available2.fragmentShaderBarycentric;
                result.fragmentShaderBarycentric = available2.fragmentShaderBarycentric == VK_TRUE;
            }
        }

        // Quad control needs maximal reconvergence: both extensions, both features.
        bool quadControlExtension = false;
        bool maximalReconvergenceExtension = false;
        for (uint32_t i = 0; i < info.enabledExtensionCount; i++)
        {
            quadControlExtension |= strcmp(info.ppEnabledExtensionNames[i], VK_KHR_SHADER_QUAD_CONTROL_EXTENSION_NAME) == 0;
            maximalReconvergenceExtension |= strcmp(info.ppEnabledExtensionNames[i], VK_KHR_SHADER_MAXIMAL_RECONVERGENCE_EXTENSION_NAME) == 0;
        }
        if (quadControlExtension && maximalReconvergenceExtension)
        {
            VkPhysicalDeviceShaderQuadControlFeaturesKHR quadControl{
                VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_SHADER_QUAD_CONTROL_FEATURES_KHR };
            VkPhysicalDeviceShaderMaximalReconvergenceFeaturesKHR maximalReconvergence{
                VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_SHADER_MAXIMAL_RECONVERGENCE_FEATURES_KHR };
            quadControl.pNext = &maximalReconvergence;
            VkPhysicalDeviceFeatures2 features2{ VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_FEATURES_2 };
            features2.pNext = &quadControl;
            VULKAN_HPP_DEFAULT_DISPATCHER.vkGetPhysicalDeviceFeatures2(
                DeviceManagerVKAccess::PhysicalDevice(deviceManager), &features2);
            if (quadControl.shaderQuadControl && maximalReconvergence.shaderMaximalReconvergence)
            {
                result.quadControl.shaderQuadControl = VK_TRUE;
                result.maximalReconvergence.shaderMaximalReconvergence = VK_TRUE;
                result.quadControl.pNext = &result.maximalReconvergence;
                result.maximalReconvergence.pNext = const_cast<void*>(info.pNext);
                info.pNext = &result.quadControl;
            }
        }

        // Donut enables the optional extensions the GPU has; the features go with them.
        for (uint32_t i = 0; i < info.enabledExtensionCount; i++)
        {
            if (strcmp(info.ppEnabledExtensionNames[i], VK_NV_RAY_TRACING_INVOCATION_REORDER_EXTENSION_NAME) == 0)
            {
                VkPhysicalDeviceRayTracingInvocationReorderFeaturesNV available2{
                    VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_RAY_TRACING_INVOCATION_REORDER_FEATURES_NV };
                VkPhysicalDeviceFeatures2 features2{ VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_FEATURES_2 };
                features2.pNext = &available2;
                VULKAN_HPP_DEFAULT_DISPATCHER.vkGetPhysicalDeviceFeatures2(
                    DeviceManagerVKAccess::PhysicalDevice(deviceManager), &features2);
                if (available2.rayTracingInvocationReorder)
                {
                    result.invocationReorder.rayTracingInvocationReorder = VK_TRUE;
                    result.invocationReorder.pNext = const_cast<void*>(info.pNext);
                    info.pNext = &result.invocationReorder;
                }
                continue;
            }
            if (strcmp(info.ppEnabledExtensionNames[i], VK_KHR_COMPUTE_SHADER_DERIVATIVES_EXTENSION_NAME) == 0)
            {
                VkPhysicalDeviceComputeShaderDerivativesFeaturesKHR available2{
                    VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_COMPUTE_SHADER_DERIVATIVES_FEATURES_KHR };
                VkPhysicalDeviceFeatures2 features2{ VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_FEATURES_2 };
                features2.pNext = &available2;
                VULKAN_HPP_DEFAULT_DISPATCHER.vkGetPhysicalDeviceFeatures2(
                    DeviceManagerVKAccess::PhysicalDevice(deviceManager), &features2);
                if (available2.computeDerivativeGroupQuads || available2.computeDerivativeGroupLinear)
                {
                    result.computeShaderDerivatives.computeDerivativeGroupQuads = available2.computeDerivativeGroupQuads;
                    result.computeShaderDerivatives.computeDerivativeGroupLinear = available2.computeDerivativeGroupLinear;
                    result.computeShaderDerivatives.pNext = const_cast<void*>(info.pNext);
                    info.pNext = &result.computeShaderDerivatives;
                }
                continue;
            }
            if (strcmp(info.ppEnabledExtensionNames[i], VK_EXT_OPACITY_MICROMAP_EXTENSION_NAME) == 0)
            {
                VkPhysicalDeviceOpacityMicromapFeaturesEXT available2{
                    VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_OPACITY_MICROMAP_FEATURES_EXT };
                VkPhysicalDeviceFeatures2 features2{ VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_FEATURES_2 };
                features2.pNext = &available2;
                VULKAN_HPP_DEFAULT_DISPATCHER.vkGetPhysicalDeviceFeatures2(
                    DeviceManagerVKAccess::PhysicalDevice(deviceManager), &features2);
                if (available2.micromap)
                {
                    result.opacityMicromap.micromap = VK_TRUE;
                    result.opacityMicromap.pNext = const_cast<void*>(info.pNext);
                    info.pNext = &result.opacityMicromap;
                }
                continue;
            }
            if (strcmp(info.ppEnabledExtensionNames[i], VK_NV_PARTITIONED_ACCELERATION_STRUCTURE_EXTENSION_NAME) == 0)
            {
                VkPhysicalDevicePartitionedAccelerationStructureFeaturesNV available2{
                    VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_PARTITIONED_ACCELERATION_STRUCTURE_FEATURES_NV };
                VkPhysicalDeviceFeatures2 features2{ VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_FEATURES_2 };
                features2.pNext = &available2;
                VULKAN_HPP_DEFAULT_DISPATCHER.vkGetPhysicalDeviceFeatures2(
                    DeviceManagerVKAccess::PhysicalDevice(deviceManager), &features2);
                if (available2.partitionedAccelerationStructure)
                {
                    result.partitionedAccelerationStructure.partitionedAccelerationStructure = VK_TRUE;
                    result.partitionedAccelerationStructure.pNext = const_cast<void*>(info.pNext);
                    info.pNext = &result.partitionedAccelerationStructure;
                }
                continue;
            }
            if (strcmp(info.ppEnabledExtensionNames[i], VK_NV_COOPERATIVE_VECTOR_EXTENSION_NAME) == 0)
            {
                VkPhysicalDeviceCooperativeVectorFeaturesNV available2{
                    VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_COOPERATIVE_VECTOR_FEATURES_NV };
                VkPhysicalDeviceFeatures2 features2{ VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_FEATURES_2 };
                features2.pNext = &available2;
                VULKAN_HPP_DEFAULT_DISPATCHER.vkGetPhysicalDeviceFeatures2(
                    DeviceManagerVKAccess::PhysicalDevice(deviceManager), &features2);
                if (available2.cooperativeVector)
                {
                    result.cooperativeVector.cooperativeVector = VK_TRUE;
                    result.cooperativeVector.cooperativeVectorTraining = available2.cooperativeVectorTraining;
                    result.cooperativeVector.pNext = const_cast<void*>(info.pNext);
                    info.pNext = &result.cooperativeVector;
                }
                continue;
            }
            if (strcmp(info.ppEnabledExtensionNames[i], VK_EXT_LINE_RASTERIZATION_EXTENSION_NAME) == 0)
            {
                VkPhysicalDeviceLineRasterizationFeaturesEXT available2{
                    VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_LINE_RASTERIZATION_FEATURES_EXT };
                VkPhysicalDeviceFeatures2 features2{ VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_FEATURES_2 };
                features2.pNext = &available2;
                VULKAN_HPP_DEFAULT_DISPATCHER.vkGetPhysicalDeviceFeatures2(
                    DeviceManagerVKAccess::PhysicalDevice(deviceManager), &features2);
                VkPhysicalDeviceLineRasterizationFeaturesEXT& lines = result.lineRasterization;
                lines.rectangularLines = available2.rectangularLines;
                lines.bresenhamLines = available2.bresenhamLines;
                lines.smoothLines = available2.smoothLines;
                lines.stippledRectangularLines = available2.stippledRectangularLines;
                lines.stippledBresenhamLines = available2.stippledBresenhamLines;
                lines.stippledSmoothLines = available2.stippledSmoothLines;
                lines.pNext = const_cast<void*>(info.pNext);
                info.pNext = &lines;
                continue;
            }
            if (strcmp(info.ppEnabledExtensionNames[i], VK_EXT_BLEND_OPERATION_ADVANCED_EXTENSION_NAME) == 0)
            {
                VkPhysicalDeviceBlendOperationAdvancedFeaturesEXT available2{
                    VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_BLEND_OPERATION_ADVANCED_FEATURES_EXT };
                VkPhysicalDeviceFeatures2 features2{ VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_FEATURES_2 };
                features2.pNext = &available2;
                VULKAN_HPP_DEFAULT_DISPATCHER.vkGetPhysicalDeviceFeatures2(
                    DeviceManagerVKAccess::PhysicalDevice(deviceManager), &features2);
                if (available2.advancedBlendCoherentOperations)
                {
                    result.blendOperationAdvanced.advancedBlendCoherentOperations = VK_TRUE;
                    result.blendOperationAdvanced.pNext = const_cast<void*>(info.pNext);
                    info.pNext = &result.blendOperationAdvanced;
                }
                continue;
            }
            if (strcmp(info.ppEnabledExtensionNames[i], VK_EXT_DESCRIPTOR_BUFFER_EXTENSION_NAME) == 0)
            {
                VkPhysicalDeviceDescriptorBufferFeaturesEXT available2{
                    VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_DESCRIPTOR_BUFFER_FEATURES_EXT };
                VkPhysicalDeviceFeatures2 features2{ VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_FEATURES_2 };
                features2.pNext = &available2;
                VULKAN_HPP_DEFAULT_DISPATCHER.vkGetPhysicalDeviceFeatures2(
                    DeviceManagerVKAccess::PhysicalDevice(deviceManager), &features2);
                if (available2.descriptorBuffer)
                {
                    result.descriptorBuffer.descriptorBuffer = VK_TRUE;
                    result.descriptorBuffer.pNext = const_cast<void*>(info.pNext);
                    info.pNext = &result.descriptorBuffer;
                }
                continue;
            }
            if (strcmp(info.ppEnabledExtensionNames[i], VK_EXT_HOST_IMAGE_COPY_EXTENSION_NAME) == 0)
            {
                VkPhysicalDeviceHostImageCopyFeaturesEXT available2{
                    VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_HOST_IMAGE_COPY_FEATURES_EXT };
                VkPhysicalDeviceFeatures2 features2{ VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_FEATURES_2 };
                features2.pNext = &available2;
                VULKAN_HPP_DEFAULT_DISPATCHER.vkGetPhysicalDeviceFeatures2(
                    DeviceManagerVKAccess::PhysicalDevice(deviceManager), &features2);
                if (available2.hostImageCopy)
                {
                    result.hostImageCopy.hostImageCopy = VK_TRUE;
                    result.hostImageCopy.pNext = const_cast<void*>(info.pNext);
                    info.pNext = &result.hostImageCopy;
                }
                continue;
            }
            if (strcmp(info.ppEnabledExtensionNames[i], VK_EXT_CONDITIONAL_RENDERING_EXTENSION_NAME) != 0)
                continue;
            VkPhysicalDeviceConditionalRenderingFeaturesEXT available2{
                VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_CONDITIONAL_RENDERING_FEATURES_EXT };
            VkPhysicalDeviceFeatures2 features2{ VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_FEATURES_2 };
            features2.pNext = &available2;
            VULKAN_HPP_DEFAULT_DISPATCHER.vkGetPhysicalDeviceFeatures2(
                DeviceManagerVKAccess::PhysicalDevice(deviceManager), &features2);
            if (available2.conditionalRendering)
            {
                result.conditionalRendering.conditionalRendering = VK_TRUE;
                result.conditionalRendering.pNext = const_cast<void*>(info.pNext);
                info.pNext = &result.conditionalRendering;
            }
        }
    }
    // Has the Vulkan device made with the core features EnableCoreFeatures turns on where the GPU
    // has them (indirect draws' counts, sparse residency, ...), into what it returns: shared with the
    // device manager's copy of the parameters, filled in when the device is made.
    static std::shared_ptr<VulkanCoreFeatures> HookCoreFeatures(DeviceManager* deviceManager, nvrhi::GraphicsAPI api,
        donut::app::DeviceCreationParameters& params)
    {
        auto vulkanFeatures = std::make_shared<VulkanCoreFeatures>();
        if (api == nvrhi::GraphicsAPI::VULKAN)
        {
            auto* vulkanDeviceManager = static_cast<DeviceManager_VK*>(deviceManager);
            params.deviceCreateInfoCallback = [vulkanDeviceManager, vulkanFeatures](VkDeviceCreateInfo& info)
            {
                EnableCoreFeatures(vulkanDeviceManager, info, *vulkanFeatures);
            };
        }
        return vulkanFeatures;
    }

    // Donut_HasSparseResidency on Vulkan: the features, and sparse binding on the graphics queue,
    // which NVRHI binds on.
    static bool VulkanSparseResidency(DeviceManager* deviceManager, const VulkanCoreFeatures& vulkanFeatures)
    {
        auto* vulkanDeviceManager = static_cast<DeviceManager_VK*>(deviceManager);
        const vk::PhysicalDevice physicalDevice = DeviceManagerVKAccess::PhysicalDevice(vulkanDeviceManager);
        const int graphicsFamily = DeviceManagerVKAccess::GraphicsQueueFamily(vulkanDeviceManager);
        const auto families = physicalDevice.getQueueFamilyProperties();
        const VkPhysicalDeviceFeatures& features = vulkanFeatures.features;
        return features.sparseBinding && features.sparseResidencyImage2D && features.shaderResourceResidency
            && graphicsFamily >= 0 && size_t(graphicsFamily) < families.size()
            && (families[graphicsFamily].queueFlags & vk::QueueFlagBits::eSparseBinding);
    }
#endif

#if DONUT_WITH_DX12
    // Donut_HasSparseResidency on D3D12: residency in shaders, from tiled resources tier 2 on.
    static bool D3D12SparseResidency(DeviceManager* deviceManager)
    {
        D3D12_FEATURE_DATA_D3D12_OPTIONS options = {};
        ID3D12Device* d3dDevice = deviceManager->GetDevice()->getNativeObject(nvrhi::ObjectTypes::D3D12_Device);
        return SUCCEEDED(d3dDevice->CheckFeatureSupport(D3D12_FEATURE_D3D12_OPTIONS, &options, sizeof(options)))
            && options.TiledResourcesTier >= D3D12_TILED_RESOURCES_TIER_2;
    }
#endif
}

// donut_interop.d.ts mirrors these enum values as plain numbers.
static_assert(int(nvrhi::GraphicsAPI::D3D11) == 0 && int(nvrhi::GraphicsAPI::D3D12) == 1 && int(nvrhi::GraphicsAPI::VULKAN) == 2);
static_assert(int(nvrhi::Feature::Meshlets) == 9 && int(nvrhi::Feature::RayTracingPipeline) == 14
    && int(nvrhi::Feature::ShaderSpecializations) == 18 && int(nvrhi::Feature::VariableRateShading) == 21
    && int(nvrhi::Feature::RayQuery) == 10);
static_assert(int(nvrhi::ShaderType::Vertex) == 0x1 && int(nvrhi::ShaderType::Hull) == 0x2
    && int(nvrhi::ShaderType::Domain) == 0x4 && int(nvrhi::ShaderType::Geometry) == 0x8
    && int(nvrhi::ShaderType::Pixel) == 0x10
    && int(nvrhi::ShaderType::Compute) == 0x20 && int(nvrhi::ShaderType::Amplification) == 0x40
    && int(nvrhi::ShaderType::Mesh) == 0x80 && int(nvrhi::ShaderType::All) == 0x3FFF);
static_assert(int(nvrhi::PrimitiveType::PointList) == 0 && int(nvrhi::PrimitiveType::LineList) == 1
    && int(nvrhi::PrimitiveType::LineStrip) == 2 && int(nvrhi::PrimitiveType::TriangleList) == 3 && int(nvrhi::PrimitiveType::TriangleStrip) == 4
    && int(nvrhi::PrimitiveType::PatchList) == 8);
static_assert(int(nvrhi::Format::UNKNOWN) == 0 && int(nvrhi::Format::R16_UINT) == 9);
static_assert(int(nvrhi::Format::RGBA8_UINT) == 17 && int(nvrhi::Format::R32_UINT) == 33 && int(nvrhi::Format::RGBA16_FLOAT) == 38
    && int(nvrhi::Format::RG32_FLOAT) == 43 && int(nvrhi::Format::RGB32_FLOAT) == 46
    && int(nvrhi::Format::RGBA8_UNORM) == 19 && int(nvrhi::Format::RGBA16_UINT) == 36 && int(nvrhi::Format::D32) == 53
    && int(nvrhi::Format::RGBA32_FLOAT) == 49 && int(nvrhi::Format::SRGBA8_UNORM) == 23
    && int(nvrhi::Format::BGRA8_UNORM) == 21 && int(nvrhi::Format::SBGRA8_UNORM) == 24);
static_assert(int(nvrhi::ResolveMode::None) == 0 && int(nvrhi::ResolveMode::SampleZero) == 1
    && int(nvrhi::ResolveMode::Average) == 2 && int(nvrhi::ResolveMode::Min) == 3 && int(nvrhi::ResolveMode::Max) == 4);
static_assert(int(nvrhi::BlendFactor::Zero) == 1 && int(nvrhi::BlendFactor::SrcAlphaSaturate) == 11
    && int(nvrhi::BlendFactor::ConstantColor) == 14 && int(nvrhi::BlendFactor::InvConstantColor) == 15);
static_assert(int(nvrhi::BlendOp::Add) == 1 && int(nvrhi::BlendOp::Max) == 5);
static_assert(int(nvrhi::LineRasterizationMode::Default) == 0 && int(nvrhi::LineRasterizationMode::Smooth) == 3);
static_assert(int(nvrhi::rt::AccelStructBuildFlags::PreferFastTrace) == 4
    && int(nvrhi::rt::AccelStructBuildFlags::AllowDataAccess) == 0x40);
static_assert(int(nvrhi::Feature::RayTracingPositionFetch) == 15);
static_assert(int(nvrhi::VariableShadingRate::e1x1) == 0 && int(nvrhi::VariableShadingRate::e4x4) == 6
    && int(nvrhi::ShadingRateCombiner::Passthrough) == 0 && int(nvrhi::ShadingRateCombiner::Override) == 1
    && int(nvrhi::ShadingRateCombiner::ApplyRelative) == 4);
static_assert(int(nvrhi::Format::R8_UINT) == 1 && int(nvrhi::Format::RG8_UINT) == 5 && int(nvrhi::Format::RG8_SNORM) == 8);
static_assert(int(nvrhi::Format::BC3_UNORM_SRGB) == 61 && int(nvrhi::Format::BC7_UNORM_SRGB) == 69);
static_assert(int(nvrhi::Format::RG32_UINT) == 41 && int(nvrhi::Format::RGBA32_UINT) == 47
    && int(nvrhi::Format::BC1_UNORM) == 56 && int(nvrhi::Format::BC3_UNORM) == 60
    && int(nvrhi::Format::BC5_UNORM) == 64 && int(nvrhi::Format::BC7_UNORM) == 68);
static_assert(int(nvrhi::SamplerAddressMode::Clamp) == 0 && int(nvrhi::SamplerAddressMode::Wrap) == 1
    && int(nvrhi::SamplerAddressMode::Border) == 2 && int(nvrhi::SamplerAddressMode::Mirror) == 3
    && int(nvrhi::SamplerAddressMode::MirrorOnce) == 4);
static_assert(int(nvrhi::LogicOp::Clear) == 0 && int(nvrhi::LogicOp::Copy) == 3 && int(nvrhi::LogicOp::Xor) == 6
    && int(nvrhi::LogicOp::Set) == 15);
static_assert(int(donut::log::Severity::None) == 0 && int(donut::log::Severity::Fatal) == 5);
// LoadMatrix copies 16 floats from TypeScript straight into these.
static_assert(sizeof(dm::float4x4) == 16 * sizeof(float));
// TypeScript lays these out in its own constant buffers, which only works if HLSL doesn't pad them.
static_assert(sizeof(LightConstants) % 16 == 0 && sizeof(PlanarViewConstants) % 16 == 0);

// Declared by DLSS.h only when Donut is built with DONUT_WITH_DLSS; the DLSS functions below take
// and return it either way.
namespace donut::render
{
    class DLSS;
}

namespace
{
    // Names for the C++ types handed to TypeScript as handles that have none of their own;
    // tools/check_interop_types.py maps handle types by these names.
    using InputLayoutDesc = std::vector<nvrhi::VertexAttributeDesc>;
    using StringList = std::vector<std::string>;
    using RandomEngine = std::default_random_engine;
    using FramebufferFactoryRef = std::shared_ptr<donut::engine::FramebufferFactory>;

    // Defined only for D3D12 (#if DONUT_WITH_DX12); the functions taking it are compiled
    // everywhere.
    struct D3D12WorkGraph;
    struct D3D12LibraryRtPipeline;
    struct D3D12GenericProgram;
}

// Defined (in the extern "C" block) only on Windows; the functions taking it are compiled
// everywhere.
struct SharedTexture;

#if defined(DONUT_INTEROP_SHARED) && DONUT_WITH_DX12
// The executables that need an Agility SDK runtime (D3D12Core.dll in bin/D3D12, or the preview one
// in bin/D3D12Preview) export its version and path (core/d3d12_agility_sdk.cpp,
// core/d3d12_preview_sdk.cpp), which D3D12 looks up in the process's executable. Under tslang's JIT
// that's tslang.exe, which doesn't, so this library (the JIT's build only) makes a device factory
// for the runtime in `folder` (next to it) and applies it to D3D12's global state before the first
// device: devices made afterwards (Donut's) use it. The first call per process decides (ptlas's
// Donut_EnableD3D12RaytracingPreview asks for the preview before the app asks for bin/D3D12), and
// nothing happens when the executable opts in itself. True when that runtime is in use.
bool UseD3D12RuntimeUnderJit(const char* folder, unsigned version)
{
    static bool s_Done = false;
    static bool s_Applied = false;
    if (s_Done)
        return s_Applied;
    s_Done = true;
    if (GetProcAddress(GetModuleHandleW(nullptr), "D3D12SDKVersion"))
        return false;
    const std::filesystem::path sdkPath = GetExecutablePath().parent_path() / folder;
    if (!std::filesystem::exists(sdkPath / "D3D12Core.dll"))
        return false;
    Microsoft::WRL::ComPtr<ID3D12SDKConfiguration1> configuration;
    Microsoft::WRL::ComPtr<ID3D12DeviceFactory> factory;
    // The path is the runtime's folder, with a trailing separator.
    const std::string path = sdkPath.string() + "\\";
    HRESULT hr = D3D12GetInterface(CLSID_D3D12SDKConfiguration, IID_PPV_ARGS(&configuration));
    if (SUCCEEDED(hr))
        hr = configuration->CreateDeviceFactory(version, path.c_str(), IID_PPV_ARGS(&factory));
    if (SUCCEEDED(hr))
        hr = factory->ApplyToGlobalState();
    if (FAILED(hr))
    {
        donut::log::warning("Cannot use the D3D12 Agility SDK runtime %u in %s (0x%08X); the system's runtime is used",
            version, path.c_str(), unsigned(hr));
        return false;
    }
    donut::log::info("Using the D3D12 Agility SDK runtime %u in %s", version, path.c_str());
    s_Applied = true;
    return true;
}
#endif

namespace donut_interop
{
    // Set by Streamline_Init (examples/streamline_demo/streamline.cpp, linked only where Streamline is): what AppOptions.Streamline
    // does to the device's parameters, to have Streamline's interposer make the device. Empty otherwise.
    std::function<void(nvrhi::GraphicsAPI, donut::app::DeviceCreationParameters&)> g_StreamlineConfigureDevice;
    // Also Streamline_Init's: what AppOptions.Streamline does to the new app's device manager (its frame
    // callbacks: Streamline's frame token, Reflex and PCL markers).
    std::function<void(donut::app::DeviceManager&)> g_StreamlineAppCreated;

    // AppOptions.Streamline: the device through Streamline, once Streamline_Init has started it.
    static void ConfigureStreamlineDevice(nvrhi::GraphicsAPI api, donut::app::DeviceCreationParameters& params)
    {
        if (g_StreamlineConfigureDevice)
            g_StreamlineConfigureDevice(api, params);
        else
            donut::log::info("AppOptions.Streamline without Streamline_Init: the device is made without Streamline");
    }

    static void StreamlineAppCreated(donut::app::DeviceManager& deviceManager)
    {
        if (g_StreamlineAppCreated)
            g_StreamlineAppCreated(deviceManager);
    }
}

extern "C"
{
    // --- Application -----------------------------------------------------------------------

#if defined(DONUT_JIT_AGILITY_SDK_VERSION) && DONUT_WITH_DX12
    static void UseAgilitySdkUnderJit()
    {
        UseD3D12RuntimeUnderJit("D3D12", DONUT_JIT_AGILITY_SDK_VERSION);
    }
#endif

    // Values of the `options` bit mask of Donut_CreateAppWithOptions.
    enum AppOptions
    {
        AppOption_RayTracing = 1, // enables the Vulkan ray tracing extensions (D3D12 has them built in)
        AppOption_ComputeQueue = 2, // creates a separate compute queue (nvrhi::CommandQueue::Compute)
        AppOption_DebugRuntime = 4, // enables the graphics API's debug layer and NVRHI's validation layer
        AppOption_Fullscreen = 8, // starts in fullscreen at the monitor's native resolution
        AppOption_NoVsync = 16, // starts with vertical sync off
        AppOption_PerMonitorDpi = 32, // DPI aware, with ImGui scaled explicitly (as Donut's feature demo)
        AppOption_Dlss = 64, // with Vulkan, enables the extensions DLSS needs (when built with DONUT_WITH_DLSS)
        AppOption_UnormBackBuffer = 128, // UNORM back buffers instead of sRGB ones
        AppOption_HdrBackBuffer = 256, // R10G10B10A2_UNORM back buffers, for HDR10 (Donut_SetSwapChainColorSpace)
        AppOption_ShaderPrintf = 512, // with Vulkan, shaders' printf through the validation layer (Donut_HasShaderPrintf)
        AppOption_DescriptorBuffers = 1024, // with Vulkan, descriptor sets in buffers (Donut_HasDescriptorBuffers)
        AppOption_HeapDirectlyIndexed = 2048, // with D3D12, ResourceDescriptorHeap[] in shaders (mutable bindless layouts)
        AppOption_Streamline = 4096, // the device made through Streamline (g_StreamlineConfigureDevice, set by Streamline_Init)
    };

    // The nvrhi::IMessageCallback the devices made after Donut_SetNvrhiMessageCallback get: null for
    // Donut's (DefaultMessageCallback, which logs).
    static nvrhi::IMessageCallback* g_NvrhiMessageCallback = nullptr;

    // Sets it: an object of a tslang class implementing nvrhi::IMessageCallback (core/nvrhi.ts),
    // which the caller keeps alive for as long as the devices live; null for Donut's again.
    DONUT_API void Donut_SetNvrhiMessageCallback(void* callback)
    {
        g_NvrhiMessageCallback = static_cast<nvrhi::IMessageCallback*>(callback);
    }

    // What Donut does with an NVRHI message - logs it, and a Fatal one ends the program - for a
    // callback that passes messages on.
    DONUT_API void Donut_LogNvrhiMessage(int severity, const char* text)
    {
        donut::app::DefaultMessageCallback::GetInstance().message(static_cast<nvrhi::MessageSeverity>(severity), text);
    }

    // Creates the device and window for graphicsApi (an nvrhi::GraphicsAPI value), with the
    // AppOptions bits in options. Returns null on failure.
    DONUT_API App* Donut_CreateAppWithOptions(int graphicsApi, const char* title, int width, int height, int options)
    {
        // Console app: log to the console instead of Donut's default modal MessageBox on errors.
        donut::log::ConsoleApplicationMode();

        const auto api = static_cast<nvrhi::GraphicsAPI>(graphicsApi);
#if defined(DONUT_JIT_AGILITY_SDK_VERSION) && DONUT_WITH_DX12
        if (api == nvrhi::GraphicsAPI::D3D12)
            UseAgilitySdkUnderJit();
#endif
        std::unique_ptr<DeviceManager> deviceManager(DeviceManager::Create(api));
        if (!deviceManager)
            return nullptr;

        donut::app::DeviceCreationParameters params;
        params.messageCallback = g_NvrhiMessageCallback;
        params.adapterIndex = SoftwareAdapterIndex(api);
        params.backBufferWidth = static_cast<uint32_t>(width);
        params.backBufferHeight = static_cast<uint32_t>(height);
        params.vsyncEnabled = (options & AppOption_NoVsync) == 0;
        params.startFullscreen = (options & AppOption_Fullscreen) != 0;
        params.enablePerMonitorDPI = (options & AppOption_PerMonitorDpi) != 0;
        params.supportExplicitDisplayScaling = (options & AppOption_PerMonitorDpi) != 0;
        params.enableRayTracingExtensions = (options & AppOption_RayTracing) != 0;
        params.enableComputeQueue = (options & AppOption_ComputeQueue) != 0;
        params.enableDebugRuntime = (options & AppOption_DebugRuntime) != 0;
        params.enableNvrhiValidationLayer = (options & AppOption_DebugRuntime) != 0;
        // D3D12 only: Donut's Vulkan device manager turns it into other descriptor features.
        params.enableHeapDirectlyIndexed = (options & AppOption_HeapDirectlyIndexed) != 0 && api == nvrhi::GraphicsAPI::D3D12;
        // Donut's Vulkan device manager turns it into BGRA8_UNORM.
        if ((options & AppOption_UnormBackBuffer) != 0)
            params.swapChainFormat = nvrhi::Format::RGBA8_UNORM;
        // 10 bits per channel, in sRGB until Donut_SetSwapChainColorSpace asks for HDR10 (which
        // Vulkan has through VK_EXT_swapchain_colorspace).
        if ((options & AppOption_HdrBackBuffer) != 0)
        {
            params.swapChainFormat = nvrhi::Format::R10G10B10A2_UNORM;
            // It needs VK_KHR_surface, which a headless device (test mode) has no use for.
            if (g_TestFrameCount == 0)
                params.optionalVulkanInstanceExtensions.push_back("VK_EXT_swapchain_colorspace");
        }
        // Conservative rasterization where the GPU has it (Feature.ConservativeRasterization).
        params.optionalVulkanDeviceExtensions.push_back("VK_EXT_conservative_rasterization");
        // Conditional rendering (Donut_HasConditionalRendering).
        params.optionalVulkanDeviceExtensions.push_back("VK_EXT_conditional_rendering");
        // Rasterizer ordered views (Donut_HasRasterizerOrderedViews).
        params.optionalVulkanDeviceExtensions.push_back("VK_EXT_fragment_shader_interlock");
        // Barycentrics in pixel shaders (Donut_HasBarycentrics).
        params.optionalVulkanDeviceExtensions.push_back("VK_KHR_fragment_shader_barycentric");
        // Derivatives in compute shaders (Donut_GetComputeShaderDerivatives).
        params.optionalVulkanDeviceExtensions.push_back("VK_KHR_compute_shader_derivatives");
        // Shader execution reordering in ray tracing pipelines (Donut_GetShaderExecutionReordering):
        // the NV extension, whose SPIR-V instructions DXC emits as inline SPIR-V.
        if ((options & AppOption_RayTracing) != 0)
            params.optionalVulkanDeviceExtensions.push_back("VK_NV_ray_tracing_invocation_reorder");
        // The vertex positions of the triangles hit shaders hit (Feature.RayTracingPositionFetch;
        // Donut chains its feature, on).
        if ((options & AppOption_RayTracing) != 0)
            params.optionalVulkanDeviceExtensions.push_back("VK_KHR_ray_tracing_position_fetch");
        // Opacity micromaps in BLASes (Feature.RayTracingOpacityMicromap; its feature chained by
        // EnableCoreFeatures).
        if ((options & AppOption_RayTracing) != 0)
            params.optionalVulkanDeviceExtensions.push_back("VK_EXT_opacity_micromap");
        // Partitioned top level acceleration structures (core/ptlas.cpp; its feature chained by
        // EnableCoreFeatures).
        if ((options & AppOption_RayTracing) != 0)
            params.optionalVulkanDeviceExtensions.push_back(VK_NV_PARTITIONED_ACCELERATION_STRUCTURE_EXTENSION_NAME);
        // Clustered geometry (core/clas.cpp; Donut chains its feature).
        if ((options & AppOption_RayTracing) != 0)
            params.optionalVulkanDeviceExtensions.push_back(VK_NV_CLUSTER_ACCELERATION_STRUCTURE_EXTENSION_NAME);
        // Advanced blend operations (Donut_GetAdvancedBlendOperations).
        params.optionalVulkanDeviceExtensions.push_back("VK_EXT_blend_operation_advanced");
        // Quad control in shaders (Donut_HasShaderQuadControl), which needs maximal reconvergence.
        params.optionalVulkanDeviceExtensions.push_back("VK_KHR_shader_quad_control");
        params.optionalVulkanDeviceExtensions.push_back("VK_KHR_shader_maximal_reconvergence");
        // Line rasterization modes and stipple (Donut_GetLineRasterizationModes).
        params.optionalVulkanDeviceExtensions.push_back("VK_EXT_line_rasterization");
        // Memory heaps' usage and budget (Donut_QueryMemoryBudget).
        params.optionalVulkanDeviceExtensions.push_back("VK_EXT_memory_budget");
        // Cooperative vectors (Feature.CooperativeVectorInferencing; EnableCoreFeatures chains its
        // feature, on).
        params.optionalVulkanDeviceExtensions.push_back(VK_NV_COOPERATIVE_VECTOR_EXTENSION_NAME);
        // Textures written by the CPU (Donut_CreateHostCopiedTexture).
        params.optionalVulkanDeviceExtensions.push_back("VK_EXT_host_image_copy");
        // Timestamps of the device's and the host's clocks sampled together
        // (Donut_CreateCalibratedTimestamps).
        params.optionalVulkanDeviceExtensions.push_back("VK_EXT_calibrated_timestamps");
        // Descriptors pushed into command buffers (Donut_CreatePushDescriptorPipeline).
        params.optionalVulkanDeviceExtensions.push_back("VK_KHR_push_descriptor");
        // Descriptor sets in buffers (Donut_CreateDescriptorBufferPipeline): asked for only, as the
        // validation layer turns its shader instrumentation (GPU-AV, shader printf) off with them.
        if ((options & AppOption_DescriptorBuffers) != 0)
            params.optionalVulkanDeviceExtensions.push_back("VK_EXT_descriptor_buffer");
        // Shaders' printf (Donut_HasShaderPrintf): the validation layer with its printf setting on
        // (the layer reads its settings from the environment when it loads), its messages through
        // VK_EXT_debug_utils, and the non-semantic instructions printf compiles to.
        if ((options & AppOption_ShaderPrintf) != 0 && api == nvrhi::GraphicsAPI::VULKAN)
        {
#ifdef _WIN32
            _putenv_s("VK_KHRONOS_VALIDATION_PRINTF_ENABLE", "1");
#else
            setenv("VK_KHRONOS_VALIDATION_PRINTF_ENABLE", "1", 1);
#endif
            params.optionalVulkanLayers.push_back("VK_LAYER_KHRONOS_validation");
            params.optionalVulkanInstanceExtensions.push_back(VK_EXT_DEBUG_UTILS_EXTENSION_NAME);
            params.optionalVulkanDeviceExtensions.push_back(VK_KHR_SHADER_NON_SEMANTIC_INFO_EXTENSION_NAME);
        }

#if DONUT_WITH_DLSS && DONUT_WITH_VULKAN
        if ((options & AppOption_Dlss) != 0 && api == nvrhi::GraphicsAPI::VULKAN)
        {
            donut::render::DLSS::GetRequiredVulkanExtensions(
                params.optionalVulkanInstanceExtensions,
                params.optionalVulkanDeviceExtensions);
        }
#endif

        if ((options & AppOption_Streamline) != 0)
            donut_interop::ConfigureStreamlineDevice(api, params);

        // D3D12's ExecuteIndirect does all of it but buffer addresses; D3D11 has single indirect draws.
        int indirectDrawSupport = api == nvrhi::GraphicsAPI::D3D12 ? IndirectDraw_MultiDraw | IndirectDraw_FirstInstance | IndirectDraw_Count
            : api == nvrhi::GraphicsAPI::D3D11 ? IndirectDraw_FirstInstance : 0;
#if DONUT_WITH_VULKAN
        auto vulkanFeatures = HookCoreFeatures(deviceManager.get(), api, params);
#endif

        const bool testMode = g_TestFrameCount > 0;
        const bool hiddenWindow = !testMode && g_HiddenWindowFrames > 0;
        params.startHidden = hiddenWindow;
        if (testMode ? !deviceManager->CreateHeadlessDevice(params) : !deviceManager->CreateWindowDeviceAndSwapChain(params, title))
        {
            donut::log::error("cannot initialize the graphics device");
            return nullptr;
        }
        // D3D11 and D3D12 have UAVs in pixel shaders at every feature level Donut runs on.
        bool fragmentStoresAndAtomics = api != nvrhi::GraphicsAPI::VULKAN;
        // NVRHI has no tiled resources on D3D11.
        bool sparseResidency = false;
#if DONUT_WITH_DX12
        if (api == nvrhi::GraphicsAPI::D3D12)
            sparseResidency = D3D12SparseResidency(deviceManager.get());
#endif
#if DONUT_WITH_VULKAN
        if (api == nvrhi::GraphicsAPI::VULKAN)
        {
            indirectDrawSupport = vulkanFeatures->support;
            fragmentStoresAndAtomics = vulkanFeatures->features.fragmentStoresAndAtomics == VK_TRUE;
            sparseResidency = VulkanSparseResidency(deviceManager.get(), *vulkanFeatures);
        }
#endif

        App* app = MakeApp(std::move(deviceManager), api);
        if ((options & AppOption_Streamline) != 0)
            donut_interop::StreamlineAppCreated(*app->deviceManager);
        if (hiddenWindow)
        {
            donut::log::info("Hidden window: %d frames", g_HiddenWindowFrames);
            auto hiddenPass = std::make_unique<HiddenWindowPass>(app->deviceManager.get(), g_HiddenWindowFrames);
            app->deviceManager->AddRenderPassToBack(hiddenPass.get());
            app->otherPasses.push_back(std::move(hiddenPass));
        }
        if (testMode)
        {
            // The swap chain's: its format (BGRA on Vulkan, as Donut's device manager makes it)
            // and buffer count, as render targets that can be copied from to read them.
            nvrhi::Format format = params.swapChainFormat;
            if (api == nvrhi::GraphicsAPI::VULKAN && format == nvrhi::Format::SRGBA8_UNORM)
                format = nvrhi::Format::SBGRA8_UNORM;
            else if (api == nvrhi::GraphicsAPI::VULKAN && format == nvrhi::Format::RGBA8_UNORM)
                format = nvrhi::Format::BGRA8_UNORM;
            auto offscreen = std::make_unique<OffscreenBackBuffers>();
            offscreen->frameCount = g_TestFrameCount;
            offscreen->frameSeconds = g_TestFrameSeconds;
            for (uint32_t i = 0; i < params.swapChainBufferCount; i++)
            {
                nvrhi::TextureDesc desc;
                desc.width = params.backBufferWidth;
                desc.height = params.backBufferHeight;
                desc.format = format;
                desc.isRenderTarget = true;
                desc.initialState = nvrhi::ResourceStates::RenderTarget;
                desc.keepInitialState = true;
                desc.debugName = "OffscreenBackBuffer";
                nvrhi::TextureHandle texture = app->device()->createTexture(desc);
                offscreen->framebuffers.push_back(app->device()->createFramebuffer(
                    nvrhi::FramebufferDesc().addColorAttachment(texture)));
                offscreen->textures.push_back(texture);
            }
            app->offscreen = std::move(offscreen);
        }
        // D3D12 runs pixel shaders in whole quads, helper lanes taking part in quad operations.
        app->shaderQuadControl = api == nvrhi::GraphicsAPI::D3D12;
        // D3D's line algorithms (Donut_GraphicsPipelineSetLineRasterization): quadrilateral lines
        // with multisampling on, aliased ones without, alpha antialiased ones; no stipple.
        if (api != nvrhi::GraphicsAPI::VULKAN)
            app->lineRasterizationModes = LineRasterization_Rectangular | LineRasterization_Bresenham | LineRasterization_Smooth;
        app->indirectDrawSupport = indirectDrawSupport;
        app->fragmentStoresAndAtomics = fragmentStoresAndAtomics;
        app->sparseResidency = sparseResidency;
        // D3D12 has predication from a buffer built in.
        app->conditionalRendering = api == nvrhi::GraphicsAPI::D3D12;
        // And CPU writes into textures (WriteToSubresource) in CPU-accessible custom heaps.
        app->hostImageCopy = api == nvrhi::GraphicsAPI::D3D12;
#if DONUT_WITH_DX11
        if (api == nvrhi::GraphicsAPI::D3D11)
        {
            D3D11_FEATURE_DATA_D3D11_OPTIONS2 options = {};
            ID3D11Device* d3dDevice = app->device()->getNativeObject(nvrhi::ObjectTypes::D3D11_Device);
            app->rasterizerOrderedViews = SUCCEEDED(d3dDevice->CheckFeatureSupport(D3D11_FEATURE_D3D11_OPTIONS2, &options, sizeof(options)))
                && options.ROVsSupported;
            D3D11_FEATURE_DATA_D3D11_OPTIONS options0 = {};
            app->logicOps = SUCCEEDED(d3dDevice->CheckFeatureSupport(D3D11_FEATURE_D3D11_OPTIONS, &options0, sizeof(options0)))
                && options0.OutputMergerLogicOp;
        }
#endif
#if DONUT_WITH_DX12
        if (api == nvrhi::GraphicsAPI::D3D12)
        {
            D3D12_FEATURE_DATA_D3D12_OPTIONS options = {};
            ID3D12Device* d3dDevice = app->device()->getNativeObject(nvrhi::ObjectTypes::D3D12_Device);
            app->rasterizerOrderedViews = SUCCEEDED(d3dDevice->CheckFeatureSupport(D3D12_FEATURE_D3D12_OPTIONS, &options, sizeof(options)))
                && options.ROVsSupported;
            app->logicOps = options.OutputMergerLogicOp != FALSE;
            D3D12_FEATURE_DATA_D3D12_OPTIONS2 options2 = {};
            app->depthBoundsTest = SUCCEEDED(d3dDevice->CheckFeatureSupport(D3D12_FEATURE_D3D12_OPTIONS2, &options2, sizeof(options2)))
                && options2.DepthBoundsTestSupported;
            D3D12_FEATURE_DATA_D3D12_OPTIONS3 options3 = {};
            app->barycentrics = SUCCEEDED(d3dDevice->CheckFeatureSupport(D3D12_FEATURE_D3D12_OPTIONS3, &options3, sizeof(options3)))
                && options3.BarycentricsSupported;
            // Shader model 6.2's native 16-bit types: anywhere, root constants included.
            D3D12_FEATURE_DATA_D3D12_OPTIONS4 options4 = {};
            app->native16Bit = SUCCEEDED(d3dDevice->CheckFeatureSupport(D3D12_FEATURE_D3D12_OPTIONS4, &options4, sizeof(options4)))
                && options4.Native16BitShaderOpsSupported;
            app->native16BitConstants = app->native16Bit;
            // Hit objects and MaybeReorderThread: shader model 6.9 with raytracing tier 1.2 (DXR
            // 1.2). D3D12 doesn't tell whether the GPU actually reorders.
            D3D12_FEATURE_DATA_D3D12_OPTIONS5 options5 = {};
            D3D12_FEATURE_DATA_SHADER_MODEL shaderModel69 = { D3D_SHADER_MODEL_6_9 };
            if (SUCCEEDED(d3dDevice->CheckFeatureSupport(D3D12_FEATURE_D3D12_OPTIONS5, &options5, sizeof(options5)))
                && options5.RaytracingTier >= D3D12_RAYTRACING_TIER_1_2
                && SUCCEEDED(d3dDevice->CheckFeatureSupport(D3D12_FEATURE_SHADER_MODEL, &shaderModel69, sizeof(shaderModel69)))
                && shaderModel69.HighestShaderModel >= D3D_SHADER_MODEL_6_9)
                app->shaderExecutionReordering = ShaderExecutionReordering_HitObjects;
            // Shader model 6.6 has derivatives in compute shaders, quads for 2D thread groups and
            // linear for 1D ones.
            D3D12_FEATURE_DATA_SHADER_MODEL shaderModel = { D3D_SHADER_MODEL_6_6 };
            if (SUCCEEDED(d3dDevice->CheckFeatureSupport(D3D12_FEATURE_SHADER_MODEL, &shaderModel, sizeof(shaderModel)))
                && shaderModel.HighestShaderModel >= D3D_SHADER_MODEL_6_6)
                app->computeShaderDerivatives = ComputeDerivatives_Quads | ComputeDerivatives_Linear;
        }
#endif
#if DONUT_WITH_VULKAN
        app->pipelineStatisticsQuery = api == nvrhi::GraphicsAPI::VULKAN && vulkanFeatures->features.pipelineStatisticsQuery;
        if (api == nvrhi::GraphicsAPI::VULKAN)
            app->logicOps = vulkanFeatures->features.logicOp == VK_TRUE;
        if (api == nvrhi::GraphicsAPI::VULKAN)
            app->depthBoundsTest = vulkanFeatures->features.depthBounds == VK_TRUE;
        if (api == nvrhi::GraphicsAPI::VULKAN)
        {
            app->conditionalRendering = vulkanFeatures->conditionalRendering.conditionalRendering == VK_TRUE;
            app->hostImageCopy = vulkanFeatures->hostImageCopy.hostImageCopy == VK_TRUE;
            app->descriptorBuffers = vulkanFeatures->descriptorBuffer.descriptorBuffer == VK_TRUE
                && VULKAN_HPP_DEFAULT_DISPATCHER.vkCmdBindDescriptorBuffersEXT != nullptr;
            app->rasterizerOrderedViews = vulkanFeatures->fragmentShaderPixelInterlock;
            app->barycentrics = vulkanFeatures->fragmentShaderBarycentric;
            app->native16Bit = vulkanFeatures->native16Bit;
            app->native16BitConstants = vulkanFeatures->native16BitConstants;
            app->shaderQuadControl = vulkanFeatures->quadControl.shaderQuadControl == VK_TRUE;
            const VkPhysicalDeviceLineRasterizationFeaturesEXT& lines = vulkanFeatures->lineRasterization;
            app->lineRasterizationModes = (lines.rectangularLines ? LineRasterization_Rectangular : 0)
                | (lines.bresenhamLines ? LineRasterization_Bresenham : 0)
                | (lines.smoothLines ? LineRasterization_Smooth : 0)
                | (lines.stippledRectangularLines ? LineRasterization_StippledRectangular : 0)
                | (lines.stippledBresenhamLines ? LineRasterization_StippledBresenham : 0)
                | (lines.stippledSmoothLines ? LineRasterization_StippledSmooth : 0);
            if (vulkanFeatures->features.wideLines)
            {
                auto* vulkanDeviceManager = static_cast<DeviceManager_VK*>(app->deviceManager.get());
                VkPhysicalDeviceProperties properties{};
                VULKAN_HPP_DEFAULT_DISPATCHER.vkGetPhysicalDeviceProperties(
                    DeviceManagerVKAccess::PhysicalDevice(vulkanDeviceManager), &properties);
                app->maxLineWidth = properties.limits.lineWidthRange[1];
            }
            if (vulkanFeatures->blendOperationAdvanced.advancedBlendCoherentOperations)
            {
                auto* vulkanDeviceManager = static_cast<DeviceManager_VK*>(app->deviceManager.get());
                VkPhysicalDeviceBlendOperationAdvancedPropertiesEXT advanced{
                    VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_BLEND_OPERATION_ADVANCED_PROPERTIES_EXT };
                VkPhysicalDeviceProperties2 properties2{ VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_PROPERTIES_2 };
                properties2.pNext = &advanced;
                VULKAN_HPP_DEFAULT_DISPATCHER.vkGetPhysicalDeviceProperties2(
                    DeviceManagerVKAccess::PhysicalDevice(vulkanDeviceManager), &properties2);
                app->advancedBlendOperations = AdvancedBlend_Available
                    | (advanced.advancedBlendAllOperations ? AdvancedBlend_AllOperations : 0)
                    | (advanced.advancedBlendNonPremultipliedSrcColor ? AdvancedBlend_NonPremultipliedSrc : 0)
                    | (advanced.advancedBlendNonPremultipliedDstColor ? AdvancedBlend_NonPremultipliedDst : 0)
                    | (advanced.advancedBlendCorrelatedOverlap ? AdvancedBlend_CorrelatedOverlap : 0);
            }
            app->computeShaderDerivatives =
                (vulkanFeatures->computeShaderDerivatives.computeDerivativeGroupQuads ? ComputeDerivatives_Quads : 0)
                | (vulkanFeatures->computeShaderDerivatives.computeDerivativeGroupLinear ? ComputeDerivatives_Linear : 0);
            if (vulkanFeatures->invocationReorder.rayTracingInvocationReorder)
            {
                auto* vulkanDeviceManager = static_cast<DeviceManager_VK*>(app->deviceManager.get());
                VkPhysicalDeviceRayTracingInvocationReorderPropertiesNV reorder{
                    VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_RAY_TRACING_INVOCATION_REORDER_PROPERTIES_NV };
                VkPhysicalDeviceProperties2 properties2{ VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_PROPERTIES_2 };
                properties2.pNext = &reorder;
                VULKAN_HPP_DEFAULT_DISPATCHER.vkGetPhysicalDeviceProperties2(
                    DeviceManagerVKAccess::PhysicalDevice(vulkanDeviceManager), &properties2);
                app->shaderExecutionReordering =
                    reorder.rayTracingInvocationReorderReorderingHint == VK_RAY_TRACING_INVOCATION_REORDER_MODE_REORDER_NV
                    ? ShaderExecutionReordering_Reorders : ShaderExecutionReordering_HitObjects;
            }
        }
        if (api == nvrhi::GraphicsAPI::VULKAN && (options & AppOption_ShaderPrintf) != 0)
            CreateShaderPrintfMessenger(app);
#endif
        return app;
    }

    // Non-zero if shaders' printf output reaches Donut_UpdateShaderPrintfOutput: a Vulkan app
    // created with AppOption_ShaderPrintf where the validation layer is installed (it instruments
    // the shaders and reads their output back). Not D3D, which has no printf in shaders.
    DONUT_API int Donut_HasShaderPrintf(App* app)
    {
        return app->printfMessenger ? 1 : 0;
    }

    // Takes the messages of shaders' printf that the validation layer has delivered since the
    // last call (the layer reads them back once the GPU has finished the commands that printed
    // them), returning their count; Donut_GetShaderPrintfLine's lines until the next call.
    DONUT_API int Donut_UpdateShaderPrintfOutput(App* app)
    {
        std::lock_guard<std::mutex> lock(app->printfMutex);
        app->printfLines.clear();
        app->printfLines.swap(app->printfReceived);
        return static_cast<int>(app->printfLines.size());
    }

    // The index-th message Donut_UpdateShaderPrintfOutput took (the layer's text, the shader's
    // formatted output at its end); valid until the next Donut_UpdateShaderPrintfOutput.
    DONUT_API const char* Donut_GetShaderPrintfLine(App* app, int index)
    {
        if (index < 0 || size_t(index) >= app->printfLines.size())
            return "";
        return app->printfLines[index].c_str();
    }

    // IndirectDrawSupport bits: what the app's device does with indirect draws.
    DONUT_API int Donut_GetIndirectDrawSupport(App* app)
    {
        return app->indirectDrawSupport;
    }

    // Non-zero if pixel shaders can write to UAVs and do atomics on them (Vulkan's
    // fragmentStoresAndAtomics; always on D3D11 and D3D12; 0 for headless apps).
    DONUT_API int Donut_HasFragmentStoresAndAtomics(App* app)
    {
        return app->fragmentStoresAndAtomics ? 1 : 0;
    }

    // Vulkan's conservative rasterization properties (VkPhysicalDeviceConservativeRasterizationPropertiesEXT)
    // into dst (Ref of a `let` f32 array of 9): primitiveOverestimationSize,
    // maxExtraPrimitiveOverestimationSize, extraPrimitiveOverestimationSizeGranularity, then 1 or 0
    // for primitiveUnderestimation, conservativePointAndLineRasterization,
    // degenerateTrianglesRasterized, degenerateLinesRasterized,
    // fullyCoveredFragmentShaderInputVariable, conservativeRasterizationPostDepthCoverage. Returns 0
    // (dst untouched) on other graphics APIs or without the extension.
    DONUT_API int Donut_GetVulkanConservativeRasterizationProperties(App* app, float* dst)
    {
#if DONUT_WITH_VULKAN
        App* a = app;
        if (a->device()->getGraphicsAPI() != nvrhi::GraphicsAPI::VULKAN
            || !a->device()->queryFeatureSupport(nvrhi::Feature::ConservativeRasterization))
            return 0;
        const vk::PhysicalDevice physicalDevice = DeviceManagerVKAccess::PhysicalDevice(
            static_cast<DeviceManager_VK*>(a->deviceManager.get()));
        auto properties = vk::PhysicalDeviceConservativeRasterizationPropertiesEXT();
        vk::PhysicalDeviceProperties2 properties2;
        properties2.pNext = &properties;
        physicalDevice.getProperties2(&properties2);
        dst[0] = properties.primitiveOverestimationSize;
        dst[1] = properties.maxExtraPrimitiveOverestimationSize;
        dst[2] = properties.extraPrimitiveOverestimationSizeGranularity;
        dst[3] = properties.primitiveUnderestimation ? 1.f : 0.f;
        dst[4] = properties.conservativePointAndLineRasterization ? 1.f : 0.f;
        dst[5] = properties.degenerateTrianglesRasterized ? 1.f : 0.f;
        dst[6] = properties.degenerateLinesRasterized ? 1.f : 0.f;
        dst[7] = properties.fullyCoveredFragmentShaderInputVariable ? 1.f : 0.f;
        dst[8] = properties.conservativeRasterizationPostDepthCoverage ? 1.f : 0.f;
        return 1;
#else
        return 0;
#endif
    }

    // D3D12's conservative rasterization tier (D3D12_CONSERVATIVE_RASTERIZATION_TIER, 0 for none);
    // 0 on other graphics APIs.
    DONUT_API int Donut_GetD3D12ConservativeRasterizationTier(App* app)
    {
#if DONUT_WITH_DX12
        nvrhi::IDevice* device = app->device();
        if (device->getGraphicsAPI() == nvrhi::GraphicsAPI::D3D12)
        {
            D3D12_FEATURE_DATA_D3D12_OPTIONS options = {};
            ID3D12Device* d3dDevice = device->getNativeObject(nvrhi::ObjectTypes::D3D12_Device);
            if (SUCCEEDED(d3dDevice->CheckFeatureSupport(D3D12_FEATURE_D3D12_OPTIONS, &options, sizeof(options))))
                return static_cast<int>(options.ConservativeRasterizationTier);
        }
#endif
        return 0;
    }

    // Non-zero if textures can be written by the CPU without a copy on the GPU
    // (Donut_CreateHostCopiedTexture): Vulkan with VK_EXT_host_image_copy, D3D12.
    DONUT_API int Donut_HasHostImageCopy(App* app)
    {
        return app->hostImageCopy ? 1 : 0;
    }

    // A DDS file's texture (path relative to the executable's directory, all its levels; sRGB != 0
    // views 8-bit RGBA data as sRGB), written into the texture by the CPU, with no staging buffer
    // and no command list: Vulkan's VK_EXT_host_image_copy (an optimally tiled, device-local image
    // made for host transfers, its layout changed on the host with vkTransitionImageLayoutEXT and its
    // levels written with vkCopyMemoryToImageEXT), D3D12's WriteToSubresource (a texture in a
    // CPU-writable custom heap). It rests as a shader resource. Release it with
    // Donut_ReleaseObject. Null (after logging why) on failure; requires Donut_HasHostImageCopy.
    DONUT_API HostCopiedTexture* Donut_CreateHostCopiedTexture(App* app, const char* path, int sRGB, const char* debugName)
    {
        App* a = app;
        nvrhi::IDevice* device = a->device();
        if (!a->hostImageCopy)
        {
            donut::log::error("The device can't write textures from the CPU");
            return nullptr;
        }
        const std::filesystem::path fullPath = GetExecutablePath().parent_path() / path;
        donut::engine::TextureData data;
        data.data = donut::vfs::NativeFileSystem().readFile(fullPath);
        if (!data.data || !donut::engine::LoadDDSTextureFromMemory(data) || data.dimension != nvrhi::TextureDimension::Texture2D)
        {
            donut::log::error("Cannot load the 2D DDS texture %s", fullPath.string().c_str());
            return nullptr;
        }
        nvrhi::Format format = data.format;
        if (sRGB && format == nvrhi::Format::RGBA8_UNORM)
            format = nvrhi::Format::SRGBA8_UNORM;
        const uint8_t* bytes = static_cast<const uint8_t*>(data.data->data());

        nvrhi::TextureDesc desc;
        desc.width = data.width;
        desc.height = data.height;
        desc.mipLevels = data.mipLevels;
        desc.format = format;
        desc.dimension = nvrhi::TextureDimension::Texture2D;
        desc.initialState = nvrhi::ResourceStates::ShaderResource;
        desc.keepInitialState = true;
        desc.debugName = debugName;

        auto texture = std::make_shared<HostCopiedTexture>();
        texture->app = a;
#if DONUT_WITH_VULKAN
        if (device->getGraphicsAPI() == nvrhi::GraphicsAPI::VULKAN)
        {
            const vk::PhysicalDevice physicalDevice = DeviceManagerVKAccess::PhysicalDevice(
                static_cast<DeviceManager_VK*>(a->deviceManager.get()));
            VkDevice vkDevice = device->getNativeObject(nvrhi::ObjectTypes::VK_Device);
            const VkFormat vkFormat = nvrhi::vulkan::convertFormat(format);

            // The format must take host transfers.
            VkFormatProperties3 properties3{ VK_STRUCTURE_TYPE_FORMAT_PROPERTIES_3 };
            VkFormatProperties2 properties2{ VK_STRUCTURE_TYPE_FORMAT_PROPERTIES_2 };
            properties2.pNext = &properties3;
            VULKAN_HPP_DEFAULT_DISPATCHER.vkGetPhysicalDeviceFormatProperties2(physicalDevice, vkFormat, &properties2);
            if ((properties3.optimalTilingFeatures & VK_FORMAT_FEATURE_2_HOST_IMAGE_TRANSFER_BIT_EXT) == 0)
            {
                donut::log::error("The format of %s doesn't support host image transfers", fullPath.string().c_str());
                return nullptr;
            }

            VkImageCreateInfo imageInfo{ VK_STRUCTURE_TYPE_IMAGE_CREATE_INFO };
            imageInfo.imageType = VK_IMAGE_TYPE_2D;
            imageInfo.format = vkFormat;
            imageInfo.extent = { data.width, data.height, 1 };
            imageInfo.mipLevels = data.mipLevels;
            imageInfo.arrayLayers = 1;
            imageInfo.samples = VK_SAMPLE_COUNT_1_BIT;
            imageInfo.tiling = VK_IMAGE_TILING_OPTIMAL;
            imageInfo.usage = VK_IMAGE_USAGE_SAMPLED_BIT | VK_IMAGE_USAGE_HOST_TRANSFER_BIT_EXT;
            imageInfo.sharingMode = VK_SHARING_MODE_EXCLUSIVE;
            imageInfo.initialLayout = VK_IMAGE_LAYOUT_UNDEFINED;
            if (VULKAN_HPP_DEFAULT_DISPATCHER.vkCreateImage(vkDevice, &imageInfo, nullptr, &texture->image) != VK_SUCCESS)
                return nullptr;

            // Device-local memory.
            VkMemoryRequirements requirements{};
            VULKAN_HPP_DEFAULT_DISPATCHER.vkGetImageMemoryRequirements(vkDevice, texture->image, &requirements);
            VkPhysicalDeviceMemoryProperties memoryProperties{};
            VULKAN_HPP_DEFAULT_DISPATCHER.vkGetPhysicalDeviceMemoryProperties(physicalDevice, &memoryProperties);
            uint32_t memoryType = UINT32_MAX;
            for (uint32_t i = 0; i < memoryProperties.memoryTypeCount && memoryType == UINT32_MAX; i++)
            {
                if ((requirements.memoryTypeBits & (1u << i)) &&
                    (memoryProperties.memoryTypes[i].propertyFlags & VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT))
                    memoryType = i;
            }
            VkMemoryAllocateInfo allocateInfo{ VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO };
            allocateInfo.allocationSize = requirements.size;
            allocateInfo.memoryTypeIndex = memoryType;
            if (memoryType == UINT32_MAX ||
                VULKAN_HPP_DEFAULT_DISPATCHER.vkAllocateMemory(vkDevice, &allocateInfo, nullptr, &texture->memory) != VK_SUCCESS ||
                VULKAN_HPP_DEFAULT_DISPATCHER.vkBindImageMemory(vkDevice, texture->image, texture->memory, 0) != VK_SUCCESS)
            {
                donut::log::error("Cannot allocate the memory of %s", fullPath.string().c_str());
                return nullptr;
            }

            // On the host: the layout the shaders read it in, then every level.
            VkHostImageLayoutTransitionInfoEXT transition{ VK_STRUCTURE_TYPE_HOST_IMAGE_LAYOUT_TRANSITION_INFO_EXT };
            transition.image = texture->image;
            transition.oldLayout = VK_IMAGE_LAYOUT_UNDEFINED;
            transition.newLayout = VK_IMAGE_LAYOUT_SHADER_READ_ONLY_OPTIMAL;
            transition.subresourceRange = { VK_IMAGE_ASPECT_COLOR_BIT, 0, data.mipLevels, 0, 1 };
            if (VULKAN_HPP_DEFAULT_DISPATCHER.vkTransitionImageLayoutEXT(vkDevice, 1, &transition) != VK_SUCCESS)
                return nullptr;
            std::vector<VkMemoryToImageCopyEXT> regions(data.mipLevels);
            for (uint32_t mip = 0; mip < data.mipLevels; mip++)
            {
                VkMemoryToImageCopyEXT& region = regions[mip];
                region.sType = VK_STRUCTURE_TYPE_MEMORY_TO_IMAGE_COPY_EXT;
                region.pHostPointer = bytes + data.dataLayout[0][mip].dataOffset;
                region.imageSubresource = { VK_IMAGE_ASPECT_COLOR_BIT, mip, 0, 1 };
                region.imageExtent = { std::max(data.width >> mip, 1u), std::max(data.height >> mip, 1u), 1 };
            }
            VkCopyMemoryToImageInfoEXT copyInfo{ VK_STRUCTURE_TYPE_COPY_MEMORY_TO_IMAGE_INFO_EXT };
            copyInfo.dstImage = texture->image;
            copyInfo.dstImageLayout = VK_IMAGE_LAYOUT_SHADER_READ_ONLY_OPTIMAL;
            copyInfo.regionCount = static_cast<uint32_t>(regions.size());
            copyInfo.pRegions = regions.data();
            if (VULKAN_HPP_DEFAULT_DISPATCHER.vkCopyMemoryToImageEXT(vkDevice, &copyInfo) != VK_SUCCESS)
            {
                donut::log::error("Cannot copy %s to its image", fullPath.string().c_str());
                return nullptr;
            }
            texture->texture = device->createHandleForNativeTexture(nvrhi::ObjectTypes::VK_Image, nvrhi::Object(texture->image), desc);
        }
#endif
#if DONUT_WITH_DX12
        if (device->getGraphicsAPI() == nvrhi::GraphicsAPI::D3D12)
        {
            ID3D12Device* d3dDevice = device->getNativeObject(nvrhi::ObjectTypes::D3D12_Device);
            // A heap the CPU writes (write-combined) and the GPU reads, in system memory on a
            // discrete adapter.
            D3D12_HEAP_PROPERTIES heap = {};
            heap.Type = D3D12_HEAP_TYPE_CUSTOM;
            heap.CPUPageProperty = D3D12_CPU_PAGE_PROPERTY_WRITE_COMBINE;
            heap.MemoryPoolPreference = D3D12_MEMORY_POOL_L0;
            const CD3DX12_RESOURCE_DESC resourceDesc = CD3DX12_RESOURCE_DESC::Tex2D(nvrhi::d3d12::convertFormat(format),
                data.width, data.height, 1, static_cast<UINT16>(data.mipLevels));
            Microsoft::WRL::ComPtr<ID3D12Resource> resource;
            if (FAILED(d3dDevice->CreateCommittedResource(&heap, D3D12_HEAP_FLAG_NONE, &resourceDesc,
                D3D12_RESOURCE_STATE_COMMON, nullptr, IID_PPV_ARGS(&resource))))
            {
                donut::log::error("Cannot create a CPU-writable texture for %s", fullPath.string().c_str());
                return nullptr;
            }
            for (uint32_t mip = 0; mip < data.mipLevels; mip++)
            {
                const auto& level = data.dataLayout[0][mip];
                // Mapped with no CPU pointer: WriteToSubresource does the writing.
                if (FAILED(resource->Map(mip, nullptr, nullptr)) ||
                    FAILED(resource->WriteToSubresource(mip, nullptr, bytes + level.dataOffset, static_cast<UINT>(level.rowPitch),
                        static_cast<UINT>(level.depthPitch))))
                {
                    donut::log::error("Cannot write %s into its texture", fullPath.string().c_str());
                    return nullptr;
                }
                resource->Unmap(mip, nullptr);
            }
            texture->texture = device->createHandleForNativeTexture(nvrhi::ObjectTypes::D3D12_Resource, nvrhi::Object(resource.Get()), desc);
        }
#endif
        if (!texture->texture)
        {
            donut::log::error("Host image copies need Vulkan or D3D12");
            return nullptr;
        }
        return a->OwnObject(texture);
    }

    // The texture of a Donut_CreateHostCopiedTexture.
    DONUT_API nvrhi::ITexture* Donut_GetHostCopiedTexture(HostCopiedTexture* hostCopiedTexture)
    {
        return hostCopiedTexture->texture;
    }

    // Non-zero if 2D textures can be tiled (Donut_CreateTiledTexture) and shaders can tell whether
    // what they sample is mapped (CheckAccessFullyMapped): D3D12 with tiled resources tier 2, Vulkan
    // with sparse residency of 2D images, shaderResourceResidency and sparse binding on the graphics
    // queue; never D3D11.
    DONUT_API int Donut_HasSparseResidency(App* app)
    {
        return app->sparseResidency ? 1 : 0;
    }

    // Same, without options.
    DONUT_API App* Donut_CreateAppForAPI(int graphicsApi, const char* title, int width, int height)
    {
        return Donut_CreateAppWithOptions(graphicsApi, title, width, height, 0);
    }

    // Same, with the graphics API picked from the command line (-d3d11, -d3d12, -vk; D3D12 by
    // default on Windows).
    DONUT_API App* Donut_CreateApp(int argc, const char* const* argv, const char* title, int width, int height)
    {
        const nvrhi::GraphicsAPI api = donut::app::GetGraphicsAPIFromCommandLine(argc, argv);
        return Donut_CreateAppForAPI(static_cast<int>(api), title, width, height);
    }

    // Creates a device without a window or swap chain, for compute work; adapterIndex -1 picks
    // the default adapter. Such an app has no passes: run work with Donut_*CommandList. Of the
    // AppOptions bits, the device's apply (ray tracing, compute queue, debug runtime). Returns
    // null on failure.
    DONUT_API App* Donut_CreateHeadlessAppWithOptions(int graphicsApi, int adapterIndex, int options)
    {
        donut::log::ConsoleApplicationMode();

        const auto api = static_cast<nvrhi::GraphicsAPI>(graphicsApi);
        std::unique_ptr<DeviceManager> deviceManager(DeviceManager::Create(api));
        if (!deviceManager)
            return nullptr;

        donut::app::DeviceCreationParameters params;
        params.messageCallback = g_NvrhiMessageCallback;
        params.adapterIndex = adapterIndex;
        params.enableRayTracingExtensions = (options & AppOption_RayTracing) != 0;
        params.enableComputeQueue = (options & AppOption_ComputeQueue) != 0;
        params.enableDebugRuntime = (options & AppOption_DebugRuntime) != 0;
        params.enableNvrhiValidationLayer = (options & AppOption_DebugRuntime) != 0;
        // D3D12 only: Donut's Vulkan device manager turns it into other descriptor features.
        params.enableHeapDirectlyIndexed = (options & AppOption_HeapDirectlyIndexed) != 0 && api == nvrhi::GraphicsAPI::D3D12;
#if DONUT_WITH_VULKAN
        // the core features a window's device has (Donut_CreateAppWithOptions), and of its optional
        // extensions those of cooperative vectors, opacity micromaps, partitioned TLASes, clustered
        // geometry and position fetch
        auto vulkanFeatures = HookCoreFeatures(deviceManager.get(), api, params);
        params.optionalVulkanDeviceExtensions.push_back(VK_NV_COOPERATIVE_VECTOR_EXTENSION_NAME);
        if ((options & AppOption_RayTracing) != 0)
        {
            params.optionalVulkanDeviceExtensions.push_back("VK_EXT_opacity_micromap");
            params.optionalVulkanDeviceExtensions.push_back(VK_NV_PARTITIONED_ACCELERATION_STRUCTURE_EXTENSION_NAME);
            params.optionalVulkanDeviceExtensions.push_back(VK_NV_CLUSTER_ACCELERATION_STRUCTURE_EXTENSION_NAME);
            params.optionalVulkanDeviceExtensions.push_back("VK_KHR_ray_tracing_position_fetch");
        }
#endif
        if ((options & AppOption_Streamline) != 0)
            donut_interop::ConfigureStreamlineDevice(api, params);

        if (!deviceManager->CreateHeadlessDevice(params))
            return nullptr;

        // what Donut_GetIndirectDrawSupport and Donut_HasSparseResidency say, as for a window's device
        int indirectDrawSupport = api == nvrhi::GraphicsAPI::D3D12 ? IndirectDraw_MultiDraw | IndirectDraw_FirstInstance | IndirectDraw_Count
            : api == nvrhi::GraphicsAPI::D3D11 ? IndirectDraw_FirstInstance : 0;
        bool sparseResidency = false;
#if DONUT_WITH_DX12
        if (api == nvrhi::GraphicsAPI::D3D12)
            sparseResidency = D3D12SparseResidency(deviceManager.get());
#endif
#if DONUT_WITH_VULKAN
        if (api == nvrhi::GraphicsAPI::VULKAN)
        {
            indirectDrawSupport = vulkanFeatures->support;
            sparseResidency = VulkanSparseResidency(deviceManager.get(), *vulkanFeatures);
        }
#endif

        App* app = MakeApp(std::move(deviceManager), api);
        app->indirectDrawSupport = indirectDrawSupport;
        app->sparseResidency = sparseResidency;
        if ((options & AppOption_Streamline) != 0)
            donut_interop::StreamlineAppCreated(*app->deviceManager);
        return app;
    }

    // Same, with no options.
    DONUT_API App* Donut_CreateHeadlessApp(int graphicsApi, int adapterIndex)
    {
        return Donut_CreateHeadlessAppWithOptions(graphicsApi, adapterIndex, 0);
    }

    // Lists the adapters for graphicsApi. Returns null (after logging why) on failure.
    DONUT_API AdapterList* Donut_EnumerateAdapters(int graphicsApi)
    {
        donut::log::ConsoleApplicationMode();

        const auto api = static_cast<nvrhi::GraphicsAPI>(graphicsApi);
        auto list = std::make_unique<AdapterList>();
        list->deviceManager.reset(DeviceManager::Create(api));

        donut::app::DeviceCreationParameters params;
        if (!list->deviceManager || !list->deviceManager->CreateInstance(params))
        {
            donut::log::error("Cannot initialize a %s subsystem.", nvrhi::utils::GraphicsAPIToString(api));
            return nullptr;
        }

        if (!list->deviceManager->EnumerateAdapters(list->adapters))
        {
            donut::log::error("Cannot enumerate graphics adapters.");
            return nullptr;
        }

        return list.release();
    }

    DONUT_API int Donut_GetAdapterCount(AdapterList* list)
    {
        return static_cast<int>(list->adapters.size());
    }

    DONUT_API const char* Donut_GetAdapterName(AdapterList* list, int index)
    {
        return list->adapters[index].name.c_str();
    }

    DONUT_API int Donut_GetAdapterMemoryMB(AdapterList* list, int index)
    {
        return static_cast<int>(list->adapters[index].dedicatedVideoMemory / (1024 * 1024));
    }

    // The adapter's PCI vendor ID (0x10DE NVIDIA, 0x1002 AMD, 0x8086 Intel).
    DONUT_API int Donut_GetAdapterVendorId(AdapterList* list, int index)
    {
        return static_cast<int>(list->adapters[index].vendorID);
    }

    // Names returned by Donut_GetAdapterName are invalid afterwards.
    DONUT_API void Donut_DestroyAdapterList(AdapterList* list)
    {
        delete list;
    }

    DONUT_API const char* Donut_GraphicsAPIToString(int graphicsApi)
    {
        return nvrhi::utils::GraphicsAPIToString(static_cast<nvrhi::GraphicsAPI>(graphicsApi));
    }

    DONUT_API int Donut_GetGraphicsAPIFromCommandLine(int argc, const char* const* argv)
    {
        return static_cast<int>(donut::app::GetGraphicsAPIFromCommandLine(argc, argv));
    }

    // argv[index] of the argv passed to main.
    DONUT_API const char* Donut_GetArg(const char* const* argv, int index)
    {
        return argv[index];
    }

    // Names the folder the next app loads its shaders from (bin/shaders/<name>/<api>) in place
    // of the executable's name, which under the JIT is donut_interop_shared. Call before creating the app.
    DONUT_API void Donut_SetAppName(const char* name)
    {
        g_AppName = name ? name : "";
    }

    // The path the executable is taken to have: shaders and media are looked up next to it, and
    // its name is the app's unless Donut_SetAppName gave one. For an Android app, whose process is
    // the system's app_process: core/android_main.cpp extracts the APK's shaders and media and
    // points this into that folder. Call before creating the app.
    DONUT_API void Donut_SetExecutablePath(const char* path)
    {
        g_ExecutablePath = path ? path : "";
    }

    // severity is a donut::log::Severity value; messages below it are dropped.
    DONUT_API void Donut_SetLogMinSeverity(int severity)
    {
        donut::log::SetMinSeverity(static_cast<donut::log::Severity>(severity));
    }

    // Blocks until the window is closed. In test mode, renders the frames Donut_SetTestMode
    // asked for into the offscreen back buffers instead, each one advancing the time by the same
    // step (Animate, then Render, of every pass, as the device manager's frames), waits for the
    // GPU and returns; Donut_GetCurrentBackBufferIndex is then the last frame's back buffer.
    DONUT_API void Donut_RunApp(App* app)
    {
        OffscreenBackBuffers* offscreen = app->offscreen.get();
        if (!offscreen)
        {
            app->deviceManager->RunMessageLoop();
            return;
        }

        DeviceManager* deviceManager = app->deviceManager.get();
        nvrhi::IDevice* device = app->device();
        offscreen->frameQueries.resize(offscreen->textures.size());
        for (int frame = 0; frame < offscreen->frameCount; frame++)
        {
            if (frame > 0)
                offscreen->current = (offscreen->current + 1) % uint32_t(offscreen->textures.size());
            // At most one frame in flight per back buffer.
            nvrhi::EventQueryHandle& query = offscreen->frameQueries[offscreen->current];
            if (query)
                device->waitEventQuery(query);
            else
                query = device->createEventQuery();
            device->resetEventQuery(query);
            // The device manager's frame callbacks, as its own loop calls them (the present pair around the
            // frame's end, as nothing presents).
            const auto& callbacks = deviceManager->m_callbacks;
            const uint32_t frameIndex = DeviceManagerAccess::FrameIndex(deviceManager);
            if (callbacks.beforeFrame)
                callbacks.beforeFrame(*deviceManager, frameIndex);
            // Copied: a pass may add or remove passes.
            const std::list<donut::app::IRenderPass*> passes = DeviceManagerAccess::RenderPasses(deviceManager);
            if (callbacks.beforeAnimate)
                callbacks.beforeAnimate(*deviceManager, frameIndex);
            for (donut::app::IRenderPass* pass : passes)
                pass->Animate(float(offscreen->frameSeconds));
            if (callbacks.afterAnimate)
                callbacks.afterAnimate(*deviceManager, frameIndex);
            if (callbacks.beforeRender)
                callbacks.beforeRender(*deviceManager, frameIndex);
            for (donut::app::IRenderPass* pass : passes)
                pass->Render(offscreen->framebuffers[offscreen->current]);
            if (callbacks.afterRender)
                callbacks.afterRender(*deviceManager, frameIndex);
            if (callbacks.beforePresent)
                callbacks.beforePresent(*deviceManager, frameIndex);
            device->setEventQuery(query, nvrhi::CommandQueue::Graphics);
            if (callbacks.afterPresent)
                callbacks.afterPresent(*deviceManager, frameIndex);
            app->device()->runGarbageCollection();
            DeviceManagerAccess::FrameIndex(deviceManager)++;
            if (offscreen->closeRequested)
                break;
        }
        WaitForIdleSynchronized(app->device());
        app->device()->runGarbageCollection();
    }

    // Test mode for the apps created after it: a headless device that Donut_RunApp renders
    // frameCount frames with, each frameSeconds long, into back buffers that can be read back
    // (Donut_ReadTextureLevel of Donut_GetBackBuffer); no window, so no input and no title. Also
    // makes stdout unbuffered.
    DONUT_API void Donut_SetTestMode(int frameCount, double frameSeconds)
    {
        g_TestFrameCount = std::max(frameCount, 0);
        g_TestFrameSeconds = frameSeconds;
        // What a test prints reaches its log even if it then crashes.
        setvbuf(stdout, nullptr, _IONBF, 0);
    }

    // The examples' test options in main's argv: -test renders frameCount frames, frameSeconds each,
    // without a window (Donut_SetTestMode, for the app created next); -testOutput <file> names an
    // image file for the last one (Donut_FinishTest). Non-zero if -test is given. -hiddenWindow <frames>
    // (without -test): the windowed app, its window never shown, ends after that many frames
    // (Donut_HiddenWindowFrames); also makes stdout unbuffered.
    DONUT_API int Donut_ParseTestArgs(int argc, const char* const* argv, int frameCount, double frameSeconds)
    {
        bool test = false;
        for (int i = 1; i < argc; i++)
        {
            if (strcmp(argv[i], "-test") == 0)
                test = true;
            else if (strcmp(argv[i], "-testOutput") == 0 && i + 1 < argc)
                g_TestOutput = argv[++i];
            else if (strcmp(argv[i], "-hiddenWindow") == 0 && i + 1 < argc)
                g_HiddenWindowFrames = std::max(atoi(argv[++i]), 0);
        }
        if (!test && g_HiddenWindowFrames > 0)
            setvbuf(stdout, nullptr, _IONBF, 0);
        if (test)
            Donut_SetTestMode(frameCount, frameSeconds);
        return test ? 1 : 0;
    }

    // The frames a -hiddenWindow run renders (Donut_ParseTestArgs), 0 if it isn't one (or under -test).
    DONUT_API int Donut_HiddenWindowFrames()
    {
        return g_TestFrameCount > 0 ? 0 : g_HiddenWindowFrames;
    }

    // Non-zero for an app created in test mode.
    DONUT_API int Donut_IsTestMode(App* app)
    {
        return app->offscreen ? 1 : 0;
    }

    // Destroys the app with all its passes and resources; their handles are invalid afterwards.
    DONUT_API void Donut_DestroyApp(App* app)
    {
        delete app;
    }

    // feature is an nvrhi::Feature value.
    DONUT_API int Donut_IsFeatureSupported(App* app, int feature)
    {
        return app->device()->queryFeatureSupport(static_cast<nvrhi::Feature>(feature)) ? 1 : 0;
    }

    // The fewest and most lanes a wave (subgroup) has (D3D12's WaveLaneCountMin / Max; Vulkan's one
    // subgroupSize for both); 0 without wave intrinsics (D3D11).
    static nvrhi::WaveLaneCountMinMaxFeatureInfo GetWaveLaneCounts(App* app)
    {
        nvrhi::WaveLaneCountMinMaxFeatureInfo info{};
        if (!app->device()->queryFeatureSupport(nvrhi::Feature::WaveLaneCountMinMax, &info, sizeof(info)))
            return {};
        return info;
    }

    DONUT_API int Donut_GetWaveLaneCountMin(App* app)
    {
        return static_cast<int>(GetWaveLaneCounts(app).minWaveLaneCount);
    }

    DONUT_API int Donut_GetWaveLaneCountMax(App* app)
    {
        return static_cast<int>(GetWaveLaneCounts(app).maxWaveLaneCount);
    }

    DONUT_API const char* Donut_GetRendererString(App* app)
    {
        return app->deviceManager->GetRendererString();
    }

    // The app's nvrhi::IDevice, for code that works with NVRHI directly (e.g. examples/memory_management/paging_device.cpp).
    DONUT_API void* Donut_GetNvrhiDevice(App* app)
    {
        return app->device();
    }

    // 1 if core/nvrhi.ts can call NVRHI's interfaces in this build: their vtables, member function
    // convention and std::string are MSVC x64's (core/nvrhi_abi.win32.ts) or those of Android's
    // clang and libc++ on x86-64 or AArch64 (core/nvrhi_abi.linux.ts); 0 otherwise.
    DONUT_API int Donut_CanCallNvrhiDirectly()
    {
#if defined(_MSC_VER) && defined(_M_X64)
        return 1;
#elif defined(__ANDROID__) && defined(_LIBCPP_VERSION) && (defined(__x86_64__) || defined(__aarch64__))
        return 1;
#else
        return 0;
#endif
    }

    // sizeof an NVRHI struct core/nvrhi.ts lays out as a tuple (named as in NVRHI), or -1: its
    // layout depends on the C++ build (std::string's on the CRT), so nvrhi.layoutMatches() compares
    // the two.
    DONUT_API int Donut_GetNvrhiStructSize(const char* name)
    {
        std::string_view n = name ? name : "";
        if (n == "BufferDesc")
            return int(sizeof(nvrhi::BufferDesc));
        if (n == "CommandListParameters")
            return int(sizeof(nvrhi::CommandListParameters));
        if (n == "TextureDesc")
            return int(sizeof(nvrhi::TextureDesc));
        if (n == "TextureSubresourceSet")
            return int(sizeof(nvrhi::TextureSubresourceSet));
        if (n == "Color")
            return int(sizeof(nvrhi::Color));
        if (n == "ComputePipelineDesc")
            return int(sizeof(nvrhi::ComputePipelineDesc));
        if (n == "ComputeState")
            return int(sizeof(nvrhi::ComputeState));
        if (n == "BindingLayoutItem")
            return int(sizeof(nvrhi::BindingLayoutItem));
        if (n == "BindingLayoutDesc")
            return int(sizeof(nvrhi::BindingLayoutDesc));
        if (n == "BindingSetItem")
            return int(sizeof(nvrhi::BindingSetItem));
        if (n == "BindingSetDesc")
            return int(sizeof(nvrhi::BindingSetDesc));
        if (n == "ShaderDesc")
            return int(sizeof(nvrhi::ShaderDesc));
        if (n == "FramebufferDesc")
            return int(sizeof(nvrhi::FramebufferDesc));
        if (n == "GraphicsPipelineDesc")
            return int(sizeof(nvrhi::GraphicsPipelineDesc));
        if (n == "GraphicsState")
            return int(sizeof(nvrhi::GraphicsState));
        if (n == "DrawArguments")
            return int(sizeof(nvrhi::DrawArguments));
        if (n == "SamplerDesc")
            return int(sizeof(nvrhi::SamplerDesc));
        if (n == "VertexAttributeDesc")
            return int(sizeof(nvrhi::VertexAttributeDesc));
        if (n == "TextureSlice")
            return int(sizeof(nvrhi::TextureSlice));
        if (n == "HeapDesc")
            return int(sizeof(nvrhi::HeapDesc));
        if (n == "MemoryRequirements")
            return int(sizeof(nvrhi::MemoryRequirements));
        if (n == "BindlessLayoutDesc")
            return int(sizeof(nvrhi::BindlessLayoutDesc));
        if (n == "ShaderSpecialization")
            return int(sizeof(nvrhi::ShaderSpecialization));
        if (n == "MeshletPipelineDesc")
            return int(sizeof(nvrhi::MeshletPipelineDesc));
        if (n == "MeshletState")
            return int(sizeof(nvrhi::MeshletState));
        if (n == "SamplerFeedbackTextureDesc")
            return int(sizeof(nvrhi::SamplerFeedbackTextureDesc));
        if (n == "TextureTilesMapping")
            return int(sizeof(nvrhi::TextureTilesMapping));
        if (n == "TiledTextureCoordinate")
            return int(sizeof(nvrhi::TiledTextureCoordinate));
        if (n == "TiledTextureRegion")
            return int(sizeof(nvrhi::TiledTextureRegion));
        if (n == "PackedMipDesc")
            return int(sizeof(nvrhi::PackedMipDesc));
        if (n == "SubresourceTiling")
            return int(sizeof(nvrhi::SubresourceTiling));
        if (n == "AccelStructDesc")
            return int(sizeof(nvrhi::rt::AccelStructDesc));
        if (n == "GeometryDesc")
            return int(sizeof(nvrhi::rt::GeometryDesc));
        if (n == "InstanceDesc")
            return int(sizeof(nvrhi::rt::InstanceDesc));
        if (n == "AccelStructPrebuildInfo")
            return int(sizeof(nvrhi::rt::AccelStructPrebuildInfo));
        if (n == "PipelineDesc")
            return int(sizeof(nvrhi::rt::PipelineDesc));
        if (n == "PipelineShaderDesc")
            return int(sizeof(nvrhi::rt::PipelineShaderDesc));
        if (n == "PipelineHitGroupDesc")
            return int(sizeof(nvrhi::rt::PipelineHitGroupDesc));
        if (n == "ShaderTableDesc")
            return int(sizeof(nvrhi::rt::ShaderTableDesc));
        if (n == "rt::State")
            return int(sizeof(nvrhi::rt::State));
        if (n == "DispatchRaysArguments")
            return int(sizeof(nvrhi::rt::DispatchRaysArguments));
        if (n == "OpacityMicromapDesc")
            return int(sizeof(nvrhi::rt::OpacityMicromapDesc));
        if (n == "OpacityMicromapUsageCount")
            return int(sizeof(nvrhi::rt::OpacityMicromapUsageCount));
        if (n == "cluster::OperationParams")
            return int(sizeof(nvrhi::rt::cluster::OperationParams));
        if (n == "cluster::OperationDesc")
            return int(sizeof(nvrhi::rt::cluster::OperationDesc));
        if (n == "coopvec::MatMulFormatCombo")
            return int(sizeof(nvrhi::coopvec::MatMulFormatCombo));
        if (n == "coopvec::ConvertMatrixLayoutDesc")
            return int(sizeof(nvrhi::coopvec::ConvertMatrixLayoutDesc));
        return -1;
    }

    DONUT_API void Donut_SetWindowTitle(App* app, const char* title)
    {
        if (app->offscreen)
            return;
        app->deviceManager->SetWindowTitle(title);
    }

    // Sets "<title> (<graphics API>, <fps> FPS)"; cheap enough to call every frame.
    DONUT_API void Donut_SetInformativeWindowTitle(App* app, const char* title)
    {
        if (app->offscreen)
            return;
        app->deviceManager->SetInformativeWindowTitle(title);
    }

    // Same, with extraInfo appended.
    DONUT_API void Donut_SetInformativeWindowTitleWithInfo(App* app, const char* title, const char* extraInfo)
    {
        if (app->offscreen)
            return;
        app->deviceManager->SetInformativeWindowTitle(title, true, extraInfo);
    }

    // Apps start with vsync on. The change takes effect at the start of the next frame; on
    // Vulkan it recreates the swap chain, so the passes get onBackBufferResizing.
    DONUT_API void Donut_SetVsyncEnabled(App* app, bool enabled)
    {
        app->deviceManager->SetVsyncEnabled(enabled != 0);
    }

    // Lags Donut_SetVsyncEnabled by up to a frame.
    DONUT_API int Donut_IsVsyncEnabled(App* app)
    {
        return app->deviceManager->IsVsyncEnabled() ? 1 : 0;
    }

    // Makes Donut_RunApp return after the current frame; in test mode too, before the frames it
    // was to render (a test that waits for something, as a scene loading, renders up to an upper
    // bound and stops once it has rendered what it checks).
    DONUT_API void Donut_CloseWindow(App* app)
    {
        if (app->offscreen)
        {
            app->offscreen->closeRequested = true;
            return;
        }
        glfwSetWindowShouldClose(app->deviceManager->GetWindow(), GLFW_TRUE);
    }

    // Blocks the calling thread for `milliseconds` (-test waiting on work that runs in real time,
    // as a video's decoding).
    DONUT_API void Donut_SleepMilliseconds(int milliseconds)
    {
        std::this_thread::sleep_for(std::chrono::milliseconds(std::max(milliseconds, 0)));
    }

    // The mouse cursor's mode (CursorMode): shown, hidden over the window, or hidden and captured
    // (GLFW_CURSOR_DISABLED: the mouse callback then gets unbounded virtual positions, from raw
    // mouse motion where the system has it).
    DONUT_API void Donut_SetCursorMode(App* app, int mode)
    {
        GLFWwindow* window = app->deviceManager->GetWindow();
        if (!window)
            return;
        const int modes[] = { GLFW_CURSOR_NORMAL, GLFW_CURSOR_HIDDEN, GLFW_CURSOR_DISABLED };
        glfwSetInputMode(window, GLFW_CURSOR, modes[std::clamp(mode, 0, 2)]);
        if (glfwRawMouseMotionSupported())
            glfwSetInputMode(window, GLFW_RAW_MOUSE_MOTION, mode == 2 ? GLFW_TRUE : GLFW_FALSE);
    }

    // Moves the mouse cursor to (x, y) in the mouse callback's coordinates.
    DONUT_API void Donut_SetCursorPosition(App* app, double x, double y)
    {
        donut::app::DeviceManager* deviceManager = app->deviceManager.get();
        // The inverse of DeviceManager::MousePosUpdate's scaling.
        if (!deviceManager->GetDeviceParams().supportExplicitDisplayScaling)
        {
            float scaleX = 1.f, scaleY = 1.f;
            deviceManager->GetDPIScaleInfo(scaleX, scaleY);
            x *= scaleX;
            y *= scaleY;
        }
        if (deviceManager->GetWindow())
            glfwSetCursorPos(deviceManager->GetWindow(), x, y);
    }

    // Non-zero while the window has the keyboard focus.
    DONUT_API int Donut_IsWindowFocused(App* app)
    {
        if (app->offscreen)
            return 1;
        return glfwGetWindowAttrib(app->deviceManager->GetWindow(), GLFW_FOCUSED);
    }

    // --- Resources (owned by the app until released or the app is destroyed) ---------------

    // Loads a shader compiled from the example's shaders/<example>.cfg. shaderType is an
    // nvrhi::ShaderType value. Returns null on failure.
    DONUT_API nvrhi::IShader* Donut_CreateShader(App* app, const char* fileName, const char* entryName, int shaderType)
    {
        App* a = app;
        const std::string path = std::string("app/") + fileName;
        nvrhi::ShaderHandle shader = a->shaderFactory->CreateShader(
            path.c_str(), entryName, nullptr, static_cast<nvrhi::ShaderType>(shaderType));
        return a->Own(shader);
    }

    // Same, for the permutation compiled with -D defineName=defineValue in the .cfg.
    DONUT_API nvrhi::IShader* Donut_CreateShaderWithDefine(App* app, const char* fileName, const char* entryName, int shaderType,
        const char* defineName, const char* defineValue)
    {
        App* a = app;
        const std::string path = std::string("app/") + fileName;
        const std::vector<donut::engine::ShaderMacro> defines = { { defineName, defineValue } };
        nvrhi::ShaderHandle shader = a->shaderFactory->CreateShader(
            path.c_str(), entryName, &defines, static_cast<nvrhi::ShaderType>(shaderType));
        return a->Own(shader);
    }

    // Shader library permutation compiled with -T lib -D defineName=defineValue. Returns null on failure.
    DONUT_API nvrhi::IShaderLibrary* Donut_CreateShaderLibraryWithDefine(App* app, const char* fileName, const char* defineName, const char* defineValue)
    {
        App* a = app;
        const std::string path = std::string("app/") + fileName;
        const std::vector<donut::engine::ShaderMacro> defines = { { defineName, defineValue } };
        return a->Own(a->shaderFactory->CreateShaderLibrary(path.c_str(), &defines));
    }

    // Same with several defines, "NAME=value;NAME=value".
    DONUT_API nvrhi::IShaderLibrary* Donut_CreateShaderLibraryWithDefines(App* app, const char* fileName, const char* defines)
    {
        App* a = app;
        const std::string path = std::string("app/") + fileName;
        std::vector<donut::engine::ShaderMacro> macros;
        const std::string list = defines;
        size_t start = 0;
        while (start < list.size())
        {
            size_t end = list.find(';', start);
            if (end == std::string::npos)
                end = list.size();
            const std::string item = list.substr(start, end - start);
            const size_t equals = item.find('=');
            if (equals != std::string::npos)
                macros.push_back({ item.substr(0, equals), item.substr(equals + 1) });
            start = end + 1;
        }
        return a->Own(a->shaderFactory->CreateShaderLibrary(path.c_str(), &macros));
    }

    // Loads a shader library (compiled with -T lib) from the example's shaders/<example>.cfg.
    // Returns null on failure.
    DONUT_API nvrhi::IShaderLibrary* Donut_CreateShaderLibrary(App* app, const char* fileName)
    {
        App* a = app;
        const std::string path = std::string("app/") + fileName;
        return a->Own(a->shaderFactory->CreateShaderLibrary(path.c_str(), nullptr));
    }

    // Ray tracing pipeline with one ray generation shader, one miss shader and one triangle hit
    // group made of a closest-hit shader (none if closestHitEntry is empty), all exported from
    // shaderLibrary by entry name, and one global binding layout. Returns null on failure.
    DONUT_API nvrhi::rt::IPipeline* Donut_CreateRayTracingPipeline(App* app, nvrhi::IShaderLibrary* shaderLibrary, nvrhi::IBindingLayout* bindingLayout,
        const char* rayGenEntry, const char* missEntry, const char* hitGroupName, const char* closestHitEntry,
        int maxPayloadSize)
    {
        auto* library = shaderLibrary;

        nvrhi::rt::PipelineDesc desc;
        desc.globalBindingLayouts = { bindingLayout };
        desc.shaders = {
            { "", library->getShader(rayGenEntry, nvrhi::ShaderType::RayGeneration), nullptr },
            { "", library->getShader(missEntry, nvrhi::ShaderType::Miss), nullptr }
        };
        desc.hitGroups = { nvrhi::rt::PipelineHitGroupDesc()
            .setExportName(hitGroupName)
            .setClosestHitShader(closestHitEntry && *closestHitEntry
                ? library->getShader(closestHitEntry, nvrhi::ShaderType::ClosestHit)
                : nullptr) };
        desc.maxPayloadSize = static_cast<uint32_t>(maxPayloadSize);

        App* a = app;
        return a->Own(a->device()->createRayTracingPipeline(desc));
    }

    // Same, with a closest-hit and an any-hit shader in the hit group (either may be ""), and a
    // second global binding layout (e.g. a bindless layout; null for none).
    DONUT_API nvrhi::rt::IPipeline* Donut_CreateRayTracingPipelineWithLayouts(App* app, nvrhi::IShaderLibrary* shaderLibrary, nvrhi::IBindingLayout* bindingLayout, nvrhi::IBindingLayout* secondBindingLayout,
        const char* rayGenEntry, const char* missEntry, const char* hitGroupName, const char* closestHitEntry,
        const char* anyHitEntry, int maxPayloadSize)
    {
        auto* library = shaderLibrary;
        auto entryShader = [library](const char* entry, nvrhi::ShaderType type) -> nvrhi::ShaderHandle {
            return entry && *entry ? library->getShader(entry, type) : nullptr;
        };

        nvrhi::rt::PipelineDesc desc;
        desc.globalBindingLayouts = { bindingLayout };
        if (secondBindingLayout)
            desc.globalBindingLayouts.push_back(secondBindingLayout);
        desc.shaders = {
            { "", library->getShader(rayGenEntry, nvrhi::ShaderType::RayGeneration), nullptr },
            { "", library->getShader(missEntry, nvrhi::ShaderType::Miss), nullptr }
        };
        desc.hitGroups = { nvrhi::rt::PipelineHitGroupDesc()
            .setExportName(hitGroupName)
            .setClosestHitShader(entryShader(closestHitEntry, nvrhi::ShaderType::ClosestHit))
            .setAnyHitShader(entryShader(anyHitEntry, nvrhi::ShaderType::AnyHit)) };
        desc.maxPayloadSize = static_cast<uint32_t>(maxPayloadSize);

        App* a = app;
        return a->Own(a->device()->createRayTracingPipeline(desc));
    }

    // Ray tracing pipelines of any shape: a description built up with the Donut_RtPipeline*
    // functions below, then consumed (freed) by Donut_CreateRayTracingPipelineFromDesc.
    // maxRecursionDepth: how deeply hit shaders may trace further rays (1 = no recursion).
    DONUT_API nvrhi::rt::PipelineDesc* Donut_CreateRayTracingPipelineDesc(int maxPayloadSize, int maxRecursionDepth)
    {
        auto* desc = new nvrhi::rt::PipelineDesc();
        desc->maxPayloadSize = static_cast<uint32_t>(maxPayloadSize);
        desc->maxRecursionDepth = static_cast<uint32_t>(maxRecursionDepth);
        return desc;
    }

    DONUT_API void Donut_RtPipelineAddGlobalBindingLayout(nvrhi::rt::PipelineDesc* pipelineDesc, nvrhi::IBindingLayout* bindingLayout)
    {
        pipelineDesc->globalBindingLayouts.push_back(
            bindingLayout);
    }

    // A ray generation, miss or callable shader (shaderType), exported by its entry name.
    DONUT_API void Donut_RtPipelineAddShader(nvrhi::rt::PipelineDesc* pipelineDesc, nvrhi::IShaderLibrary* shaderLibrary, const char* entryName, int shaderType)
    {
        pipelineDesc->shaders.push_back({ "",
            shaderLibrary->getShader(entryName, static_cast<nvrhi::ShaderType>(shaderType)),
            nullptr });
    }

    // A triangle hit group: closest-hit and any-hit shaders by entry name ("" for none), and an
    // optional local binding layout (D3D12 only; null for none) whose binding sets are given per
    // shader table entry.
    DONUT_API void Donut_RtPipelineAddHitGroup(nvrhi::rt::PipelineDesc* pipelineDesc, nvrhi::IShaderLibrary* shaderLibrary, const char* exportName,
        const char* closestHitEntry, const char* anyHitEntry, nvrhi::IBindingLayout* localBindingLayout)
    {
        auto* library = shaderLibrary;
        auto entryShader = [library](const char* entry, nvrhi::ShaderType type) -> nvrhi::ShaderHandle {
            return entry && *entry ? library->getShader(entry, type) : nullptr;
        };

        pipelineDesc->hitGroups.push_back(nvrhi::rt::PipelineHitGroupDesc()
            .setExportName(exportName)
            .setClosestHitShader(entryShader(closestHitEntry, nvrhi::ShaderType::ClosestHit))
            .setAnyHitShader(entryShader(anyHitEntry, nvrhi::ShaderType::AnyHit))
            .setBindingLayout(localBindingLayout));
    }

    // A procedural primitive hit group, for AABB geometries: intersection, closest-hit and any-hit
    // shaders by entry name ("" for no closest-hit / any-hit shader), and an optional local binding
    // layout as above.
    DONUT_API void Donut_RtPipelineAddProceduralHitGroup(nvrhi::rt::PipelineDesc* pipelineDesc, nvrhi::IShaderLibrary* shaderLibrary, const char* exportName,
        const char* intersectionEntry, const char* closestHitEntry, const char* anyHitEntry, nvrhi::IBindingLayout* localBindingLayout)
    {
        auto* library = shaderLibrary;
        auto entryShader = [library](const char* entry, nvrhi::ShaderType type) -> nvrhi::ShaderHandle {
            return entry && *entry ? library->getShader(entry, type) : nullptr;
        };

        pipelineDesc->hitGroups.push_back(nvrhi::rt::PipelineHitGroupDesc()
            .setExportName(exportName)
            .setIntersectionShader(entryShader(intersectionEntry, nvrhi::ShaderType::Intersection))
            .setClosestHitShader(entryShader(closestHitEntry, nvrhi::ShaderType::ClosestHit))
            .setAnyHitShader(entryShader(anyHitEntry, nvrhi::ShaderType::AnyHit))
            .setBindingLayout(localBindingLayout)
            .setIsProceduralPrimitive(true));
    }

    // The largest hit attribute structure the shaders report (D3D12's MaxAttributeSizeInBytes;
    // NVRHI's default is 8 bytes, two floats of triangle barycentrics).
    DONUT_API void Donut_RtPipelineSetMaxAttributeSize(nvrhi::rt::PipelineDesc* pipelineDesc, int byteSize)
    {
        pipelineDesc->maxAttributeSize = static_cast<uint32_t>(byteSize);
    }

    // The UAV slot (register space 0) the pipeline's shaders reach NVAPI's shader extensions
    // (nvHLSLExtns.h) through; -1, the default, for none. D3D12 only.
    DONUT_API void Donut_RtPipelineSetHlslExtensionsUAV(nvrhi::rt::PipelineDesc* pipelineDesc, int slot)
    {
        pipelineDesc->hlslExtensionsUAV = static_cast<int32_t>(slot);
    }

    // Whether the pipeline's rays see the opacity micromaps of the BLASes they trace (D3D12's
    // D3D12_RAYTRACING_PIPELINE_FLAG_ALLOW_OPACITY_MICROMAPS, Vulkan's
    // VK_PIPELINE_CREATE_RAY_TRACING_OPACITY_MICROMAP_BIT_EXT); off by default.
    DONUT_API void Donut_RtPipelineSetAllowOpacityMicromaps(nvrhi::rt::PipelineDesc* pipelineDesc, bool allow)
    {
        pipelineDesc->allowOpacityMicromaps = allow != 0;
    }

    DONUT_API void Donut_RtPipelineSetAllowClusteredGeometry(nvrhi::rt::PipelineDesc* pipelineDesc, bool allow)
    {
        pipelineDesc->allowClusters = allow != 0;
    }

    // Returns null on failure.
    DONUT_API nvrhi::rt::IPipeline* Donut_CreateRayTracingPipelineFromDesc(App* app, nvrhi::rt::PipelineDesc* pipelineDesc)
    {
        std::unique_ptr<nvrhi::rt::PipelineDesc> desc(pipelineDesc);
        App* a = app;
        return a->Own(a->device()->createRayTracingPipeline(*desc));
    }

    // An empty shader table of a pipeline, filled with the Donut_ShaderTable* functions below.
    // It keeps the pipeline alive. Returns null on failure.
    DONUT_API nvrhi::rt::IShaderTable* Donut_CreateEmptyShaderTable(App* app, nvrhi::rt::IPipeline* rayTracingPipeline)
    {
        return app->Own(rayTracingPipeline->createShaderTable());
    }

    DONUT_API void Donut_ShaderTableSetRayGeneration(nvrhi::rt::IShaderTable* shaderTable, const char* exportName)
    {
        shaderTable->setRayGenerationShader(exportName);
    }

    // Returns the miss shader's index (TraceRay's MissShaderIndex).
    DONUT_API int Donut_ShaderTableAddMiss(nvrhi::rt::IShaderTable* shaderTable, const char* exportName)
    {
        return shaderTable->addMissShader(exportName);
    }

    // Adds an entry for a hit group, with a binding set for its local binding layout (null for
    // none). Returns the entry's index.
    DONUT_API int Donut_ShaderTableAddHitGroup(nvrhi::rt::IShaderTable* shaderTable, const char* exportName, nvrhi::IBindingSet* localBindingSet)
    {
        return shaderTable->addHitGroup(exportName,
            localBindingSet);
    }

    // Same as Donut_CreateShaderTable, with caching: NVRHI keeps up to maxCachedVersions copies
    // of the table in GPU memory, instead of re-uploading it every time it's used.
    DONUT_API nvrhi::rt::IShaderTable* Donut_CreateCachedShaderTable(App* app, nvrhi::rt::IPipeline* rayTracingPipeline, const char* rayGenExport,
        const char* hitGroupExport, const char* missExport, int maxCachedVersions, const char* debugName)
    {
        nvrhi::rt::ShaderTableHandle table = rayTracingPipeline->createShaderTable(
            nvrhi::rt::ShaderTableDesc().enableCaching(static_cast<uint32_t>(maxCachedVersions)).setDebugName(debugName));
        if (!table)
            return nullptr;
        table->setRayGenerationShader(rayGenExport);
        table->addHitGroup(hitGroupExport);
        table->addMissShader(missExport);
        return app->Own(table);
    }

    // Shader table of a ray tracing pipeline, with one ray generation shader, one hit group and
    // one miss shader, named by their export names. It keeps the pipeline alive.
    DONUT_API nvrhi::rt::IShaderTable* Donut_CreateShaderTable(App* app, nvrhi::rt::IPipeline* rayTracingPipeline, const char* rayGenExport,
        const char* hitGroupExport, const char* missExport)
    {
        nvrhi::rt::ShaderTableHandle table = rayTracingPipeline->createShaderTable();
        table->setRayGenerationShader(rayGenExport);
        table->addHitGroup(hitGroupExport);
        table->addMissShader(missExport);
        return app->Own(table);
    }

    // A buffer of maxInstances top-level instances, 64 bytes each (D3D12_RAYTRACING_INSTANCE_DESC,
    // VkAccelerationStructureInstanceKHR: a row-major 3x4 transform, instance ID | mask << 24, hit group
    // offset | flags << 24, the BLAS's device address), that shaders write (a RWByteAddressBuffer,
    // Donut_BindRawBufferUAV) and Donut_BuildTopLevelASFromBuffer builds a TLAS from. An instance whose
    // BLAS address is 0 is inactive.
    DONUT_API nvrhi::IBuffer* Donut_CreateInstanceBuffer(App* app, int maxInstances, const char* debugName)
    {
        static_assert(sizeof(nvrhi::rt::InstanceDesc) == 64, "the API's instance layout");
        auto desc = nvrhi::BufferDesc()
            .setByteSize(static_cast<uint64_t>(maxInstances) * sizeof(nvrhi::rt::InstanceDesc))
            .setCanHaveUAVs(true)
            .setCanHaveRawViews(true)
            .setIsAccelStructBuildInput(true)
            .setDebugName(debugName)
            .setInitialState(nvrhi::ResourceStates::UnorderedAccess)
            .setKeepInitialState(true);

        App* a = app;
        return a->Own(a->device()->createBuffer(desc));
    }

    // An acceleration structure's GPU address (8 bytes, little-endian: a uint2 to HLSL) into buffer at
    // byteOffset, e.g. a BLAS's for the instances a shader writes (Donut_CreateInstanceBuffer).
    DONUT_API void Donut_WriteAccelStructAddress(nvrhi::ICommandList* commandList, nvrhi::IBuffer* buffer, int byteOffset,
        nvrhi::rt::IAccelStruct* accelStruct)
    {
        const uint64_t address = accelStruct->getDeviceAddress();
        commandList->writeBuffer(buffer, &address, sizeof(address), static_cast<uint64_t>(byteOffset));
    }

    // A buffer of byteSize bytes that shaders read and write as a (RW)ByteAddressBuffer
    // (Donut_BindRawBufferSRV / Donut_BindRawBufferUAV) and copies fill; it rests at UnorderedAccess.
    DONUT_API nvrhi::IBuffer* Donut_CreateRawBuffer(App* app, int byteSize, const char* debugName)
    {
        auto desc = nvrhi::BufferDesc()
            .setByteSize(static_cast<uint64_t>(byteSize))
            .setCanHaveRawViews(true)
            .setCanHaveUAVs(true)
            .setDebugName(debugName)
            .setInitialState(nvrhi::ResourceStates::UnorderedAccess)
            .setKeepInitialState(true);

        App* a = app;
        return a->Own(a->device()->createBuffer(desc));
    }

    // Buffer that acceleration structures are built from (vertex or index data), filled with
    // Donut_WriteBuffer. Returns null on failure.
    DONUT_API nvrhi::IBuffer* Donut_CreateAccelStructInputBuffer(App* app, int byteSize, const char* debugName)
    {
        auto desc = nvrhi::BufferDesc()
            .setByteSize(static_cast<uint64_t>(byteSize))
            .setIsAccelStructBuildInput(true)
            .setDebugName(debugName)
            .setInitialState(nvrhi::ResourceStates::ShaderResource)
            .setKeepInitialState(true);

        App* a = app;
        return a->Own(a->device()->createBuffer(desc));
    }

    // Same, that shaders also read as a ByteAddressBuffer (Donut_BindRawBufferSRV).
    DONUT_API nvrhi::IBuffer* Donut_CreateAccelStructInputRawBuffer(App* app, int byteSize, const char* debugName)
    {
        auto desc = nvrhi::BufferDesc()
            .setByteSize(static_cast<uint64_t>(byteSize))
            .setCanHaveRawViews(true)
            .setIsAccelStructBuildInput(true)
            .setDebugName(debugName)
            .setInitialState(nvrhi::ResourceStates::ShaderResource | nvrhi::ResourceStates::AccelStructBuildInput)
            .setKeepInitialState(true);

        App* a = app;
        return a->Own(a->device()->createBuffer(desc));
    }

    // Same, that shaders also read as a StructuredBuffer of `count` elements of `stride` bytes.
    DONUT_API nvrhi::IBuffer* Donut_CreateAccelStructInputStructuredBuffer(App* app, int stride, int count, const char* debugName)
    {
        auto desc = nvrhi::BufferDesc()
            .setByteSize(uint64_t(stride) * uint64_t(count))
            .setStructStride(static_cast<uint32_t>(stride))
            .setIsAccelStructBuildInput(true)
            .setDebugName(debugName)
            .setInitialState(nvrhi::ResourceStates::ShaderResource | nvrhi::ResourceStates::AccelStructBuildInput)
            .setKeepInitialState(true);

        App* a = app;
        return a->Own(a->device()->createBuffer(desc));
    }

    // Same, that compute shaders also write (RWStructuredBuffer): geometry made on the GPU, e.g.
    // vertices a compute shader animates each frame before the BLAS over them is rebuilt.
    DONUT_API nvrhi::IBuffer* Donut_CreateRWAccelStructInputStructuredBuffer(App* app, int stride, int count, const char* debugName)
    {
        auto desc = nvrhi::BufferDesc()
            .setByteSize(uint64_t(stride) * uint64_t(count))
            .setStructStride(static_cast<uint32_t>(stride))
            .setCanHaveUAVs(true)
            .setIsAccelStructBuildInput(true)
            .setDebugName(debugName)
            .setInitialState(nvrhi::ResourceStates::ShaderResource)
            .setKeepInitialState(true);

        App* a = app;
        return a->Own(a->device()->createBuffer(desc));
    }

    // A bottom-level acceleration structure of one opaque triangle geometry: indexCount R32_UINT
    // indices from byte indexByteOffset of indexBuffer, into vertexCount RGB32_FLOAT positions
    // every vertexStride bytes from byte vertexByteOffset of vertexBuffer (e.g. the first member
    // of interleaved vertices). Its build is recorded into an open command list, preferring fast
    // tracing, or if updatable != 0 fast builds and updates (Donut_UpdateTriangleBlas). Returns
    // null on failure.
    DONUT_API TriangleBlas* Donut_CreateTriangleBlas(App* app, nvrhi::ICommandList* commandList, nvrhi::IBuffer* indexBuffer, int indexByteOffset, int indexCount,
        nvrhi::IBuffer* vertexBuffer, int vertexByteOffset, int vertexCount, int vertexStride, int updatable, const char* debugName)
    {
        auto triangles = nvrhi::rt::GeometryTriangles()
            .setIndexBuffer(indexBuffer)
            .setIndexOffset(static_cast<uint64_t>(indexByteOffset))
            .setIndexFormat(nvrhi::Format::R32_UINT)
            .setIndexCount(static_cast<uint32_t>(indexCount))
            .setVertexBuffer(vertexBuffer)
            .setVertexOffset(static_cast<uint64_t>(vertexByteOffset))
            .setVertexFormat(nvrhi::Format::RGB32_FLOAT)
            .setVertexStride(static_cast<uint32_t>(vertexStride))
            .setVertexCount(static_cast<uint32_t>(vertexCount));

        auto blas = std::make_shared<TriangleBlas>();
        blas->desc.isTopLevel = false;
        blas->desc.debugName = debugName;
        blas->desc.buildFlags = updatable
            ? nvrhi::rt::AccelStructBuildFlags::PreferFastBuild | nvrhi::rt::AccelStructBuildFlags::AllowUpdate
            : nvrhi::rt::AccelStructBuildFlags::PreferFastTrace;
        blas->desc.addBottomLevelGeometry(nvrhi::rt::GeometryDesc()
            .setTriangles(triangles)
            .setFlags(nvrhi::rt::GeometryFlags::Opaque));

        App* a = app;
        blas->accelStruct = a->device()->createAccelStruct(blas->desc);
        if (!blas->accelStruct)
            return nullptr;
        nvrhi::utils::BuildBottomLevelAccelStruct(commandList, blas->accelStruct, blas->desc);
        return a->OwnObject(blas);
    }

    // Updates an updatable Donut_CreateTriangleBlas BLAS in place from its buffers' current
    // contents (the vertices may move, the counts stay), into an open command list.
    DONUT_API void Donut_UpdateTriangleBlas(TriangleBlas* triangleBlas, nvrhi::ICommandList* commandList)
    {
        auto* blas = triangleBlas;
        const nvrhi::rt::GeometryDesc& geometry = blas->desc.bottomLevelGeometries[0];
        commandList->buildBottomLevelAccelStruct(blas->accelStruct, &geometry, 1,
            blas->desc.buildFlags | nvrhi::rt::AccelStructBuildFlags::PerformUpdate);
    }

    // A bottom-level acceleration structure of several geometries, built up with
    // Donut_AddTriangleBlasGeometry and then built with Donut_BuildTriangleBlas.
    DONUT_API TriangleBlas* Donut_CreateEmptyTriangleBlas(App* app, const char* debugName)
    {
        auto blas = std::make_shared<TriangleBlas>();
        blas->desc.isTopLevel = false;
        blas->desc.debugName = debugName;
        return app->OwnObject(blas);
    }

    // Adds opaque triangles to an unbuilt BLAS: indexCount R32_UINT indices at indexByteOffset of
    // indexBuffer, vertexCount RGB32_FLOAT positions vertexStride bytes apart at vertexByteOffset of
    // vertexBuffer (both created for acceleration structure builds), with transform (12 floats, 3
    // rows of 4: a VkTransformMatrixKHR) applied to the positions, or none (null).
    void AddTriangleBlasGeometry(TriangleBlas* triangleBlas, nvrhi::Format indexFormat, nvrhi::IBuffer* indexBuffer, int indexByteOffset,
        int indexCount, nvrhi::IBuffer* vertexBuffer, int vertexByteOffset, int vertexCount, int vertexStride, const float* transform)
    {
        auto triangles = nvrhi::rt::GeometryTriangles()
            .setIndexBuffer(indexBuffer)
            .setIndexOffset(static_cast<uint64_t>(indexByteOffset))
            .setIndexFormat(indexFormat)
            .setIndexCount(static_cast<uint32_t>(indexCount))
            .setVertexBuffer(vertexBuffer)
            .setVertexOffset(static_cast<uint64_t>(vertexByteOffset))
            .setVertexFormat(nvrhi::Format::RGB32_FLOAT)
            .setVertexStride(static_cast<uint32_t>(vertexStride))
            .setVertexCount(static_cast<uint32_t>(vertexCount));
        auto geometry = nvrhi::rt::GeometryDesc()
            .setTriangles(triangles)
            .setFlags(nvrhi::rt::GeometryFlags::Opaque);
        if (transform)
        {
            nvrhi::rt::AffineTransform affine;
            memcpy(affine, transform, sizeof(affine));
            geometry.setTransform(affine);
        }
        triangleBlas->desc.addBottomLevelGeometry(geometry);
    }

    DONUT_API void Donut_AddTriangleBlasGeometry(TriangleBlas* triangleBlas, nvrhi::IBuffer* indexBuffer, int indexByteOffset, int indexCount,
        nvrhi::IBuffer* vertexBuffer, int vertexByteOffset, int vertexCount, int vertexStride, const float* transform)
    {
        AddTriangleBlasGeometry(triangleBlas, nvrhi::Format::R32_UINT, indexBuffer, indexByteOffset, indexCount,
            vertexBuffer, vertexByteOffset, vertexCount, vertexStride, transform);
    }

    // Same, with R16_UINT indices.
    DONUT_API void Donut_AddTriangleBlasGeometry16(TriangleBlas* triangleBlas, nvrhi::IBuffer* indexBuffer, int indexByteOffset, int indexCount,
        nvrhi::IBuffer* vertexBuffer, int vertexByteOffset, int vertexCount, int vertexStride, const float* transform)
    {
        AddTriangleBlasGeometry(triangleBlas, nvrhi::Format::R16_UINT, indexBuffer, indexByteOffset, indexCount,
            vertexBuffer, vertexByteOffset, vertexCount, vertexStride, transform);
    }

    // Adds opaque procedural primitives to an unbuilt BLAS instead: aabbCount boxes
    // (nvrhi::rt::GeometryAABB: min x y z, max x y z) aabbStride bytes apart from byteOffset of
    // aabbBuffer (created for acceleration structure builds). A BLAS holds triangles or AABBs, not
    // both.
    DONUT_API void Donut_AddTriangleBlasAabbGeometry(TriangleBlas* triangleBlas, nvrhi::IBuffer* aabbBuffer, int byteOffset, int aabbCount,
        int aabbStride)
    {
        auto aabbs = nvrhi::rt::GeometryAABBs()
            .setBuffer(aabbBuffer)
            .setOffset(static_cast<uint64_t>(byteOffset))
            .setCount(static_cast<uint32_t>(aabbCount))
            .setStride(static_cast<uint32_t>(aabbStride));
        triangleBlas->desc.addBottomLevelGeometry(nvrhi::rt::GeometryDesc()
            .setAABBs(aabbs)
            .setFlags(nvrhi::rt::GeometryFlags::Opaque));
    }

    // An unbuilt BLAS's geometryIndex-th geometry's nvrhi::rt::GeometryFlags (1 opaque, the default;
    // 0 for any-hit shaders to run; 2 no duplicate any-hit invocations).
    DONUT_API void Donut_SetTriangleBlasGeometryFlags(TriangleBlas* triangleBlas, int geometryIndex, int flags)
    {
        auto& geometries = triangleBlas->desc.bottomLevelGeometries;
        if (geometryIndex < 0 || size_t(geometryIndex) >= geometries.size())
            return;
        geometries[geometryIndex].setFlags(static_cast<nvrhi::rt::GeometryFlags>(flags));
    }

    // Links an unbuilt BLAS's geometryIndex-th (triangle) geometry to an opacity micromap array
    // (Donut_CreateOpacityMicromap): an OMM index per triangle, ommIndexFormat (R16_UINT or
    // R32_UINT) values at ommIndexOffset of ommIndexBuffer (an acceleration structure input
    // buffer); usageCounts (Ref of an int array) holds numUsageCounts entries of three ints, how
    // many triangles use OMMs of a subdivision level and format (Donut_CountOpacityMicromapUsage).
    // The BLAS keeps the array alive.
    DONUT_API void Donut_SetTriangleBlasGeometryOpacityMicromap(TriangleBlas* triangleBlas, int geometryIndex, nvrhi::rt::IOpacityMicromap* opacityMicromap,
        nvrhi::IBuffer* ommIndexBuffer, int ommIndexOffset, int ommIndexFormat, const int* usageCounts, int numUsageCounts)
    {
        auto* blas = triangleBlas;
        auto& geometries = blas->desc.bottomLevelGeometries;
        if (geometryIndex < 0 || size_t(geometryIndex) >= geometries.size()
            || geometries[geometryIndex].geometryType != nvrhi::rt::GeometryType::Triangles)
            return;

        auto counts = std::make_unique<std::vector<nvrhi::rt::OpacityMicromapUsageCount>>();
        for (int i = 0; i < numUsageCounts; i++)
        {
            nvrhi::rt::OpacityMicromapUsageCount count{};
            count.count = uint32_t(usageCounts[i * 3]);
            count.subdivisionLevel = uint32_t(usageCounts[i * 3 + 1]);
            count.format = static_cast<nvrhi::rt::OpacityMicromapFormat>(usageCounts[i * 3 + 2]);
            counts->push_back(count);
        }

        auto* omm = opacityMicromap;
        geometries[geometryIndex].geometryData.triangles
            .setOpacityMicromap(omm)
            .setOmmIndexBuffer(ommIndexBuffer)
            .setOmmIndexBufferOffset(uint64_t(ommIndexOffset))
            .setOmmIndexFormat(static_cast<nvrhi::Format>(ommIndexFormat))
            .setPOmmUsageCounts(counts->data())
            .setNumOmmUsageCounts(uint32_t(counts->size()));
        blas->opacityMicromaps.push_back(omm);
        blas->ommUsageCounts.push_back(std::move(counts));
    }

    // An opacity micromap array (requires Feature.RayTracingOpacityMicromap), built into an open
    // command list from inputBuffer's raw OMM data at inputOffset and perOmmDescs' descs at
    // descsOffset (both acceleration structure input buffers; the descs as
    // Donut_CountOpacityMicromapUsage reads them); usageCounts (Ref of an int array) holds
    // numUsageCounts entries of three ints, how many OMMs the array has of a subdivision level and
    // format (D3D12's histogram). buildFlags: nvrhi::rt::OpacityMicromapBuildFlags bits (1 fast
    // trace, 2 fast build). Returns null on failure.
    DONUT_API nvrhi::rt::IOpacityMicromap* Donut_CreateOpacityMicromap(App* app, nvrhi::ICommandList* commandList, nvrhi::IBuffer* inputBuffer, int inputOffset,
        nvrhi::IBuffer* perOmmDescs, int descsOffset, const int* usageCounts, int numUsageCounts, int buildFlags,
        const char* debugName)
    {
        nvrhi::rt::OpacityMicromapDesc desc;
        desc.setDebugName(debugName)
            .setFlags(static_cast<nvrhi::rt::OpacityMicromapBuildFlags>(buildFlags))
            .setInputBuffer(inputBuffer)
            .setInputBufferOffset(uint64_t(inputOffset))
            .setPerOmmDescs(perOmmDescs)
            .setPerOmmDescsOffset(uint64_t(descsOffset));
        for (int i = 0; i < numUsageCounts; i++)
        {
            nvrhi::rt::OpacityMicromapUsageCount count{};
            count.count = uint32_t(usageCounts[i * 3]);
            count.subdivisionLevel = uint32_t(usageCounts[i * 3 + 1]);
            count.format = static_cast<nvrhi::rt::OpacityMicromapFormat>(usageCounts[i * 3 + 2]);
            desc.counts.push_back(count);
        }

        App* a = app;
        nvrhi::rt::OpacityMicromapHandle omm = a->device()->createOpacityMicromap(desc);
        if (!omm)
            return nullptr;
        commandList->buildOpacityMicromap(omm, desc);
        return a->Own(omm);
    }

    // Builds a Donut_CreateOpacityMicromap array again, in place, from its inputs' current contents,
    // into an open command list.
    DONUT_API void Donut_BuildOpacityMicromap(nvrhi::ICommandList* commandList, nvrhi::rt::IOpacityMicromap* opacityMicromap)
    {
        auto* omm = opacityMicromap;
        commandList->buildOpacityMicromap(omm, omm->getDesc());
    }

    // Creates the BLAS of the geometries added (AccelStructBuildFlags bits: e.g. PreferFastTrace,
    // AllowDataAccess for hit shaders to read its vertex positions) and records its build into an
    // open command list. Returns 0 on failure.
    DONUT_API int Donut_BuildTriangleBlas(TriangleBlas* triangleBlas, App* app, nvrhi::ICommandList* commandList, int buildFlags)
    {
        auto* blas = triangleBlas;
        blas->desc.buildFlags = static_cast<nvrhi::rt::AccelStructBuildFlags>(buildFlags);
        blas->accelStruct = app->device()->createAccelStruct(blas->desc);
        if (!blas->accelStruct)
            return 0;
        nvrhi::utils::BuildBottomLevelAccelStruct(commandList, blas->accelStruct, blas->desc);
        return 1;
    }

    // Builds a Donut_BuildTriangleBlas BLAS again, in place (not an update), from its geometries'
    // current contents, into an open command list.
    DONUT_API void Donut_RebuildTriangleBlas(TriangleBlas* triangleBlas, nvrhi::ICommandList* commandList)
    {
        auto* blas = triangleBlas;
        if (blas->accelStruct)
            nvrhi::utils::BuildBottomLevelAccelStruct(commandList, blas->accelStruct, blas->desc);
    }

    // Points a BLAS's geometryIndex-th triangle geometry at another vertex buffer (same layout and
    // vertex count, from byte 0), for the next Donut_RebuildTriangleBlas: e.g. ping-ponged vertex
    // buffers a compute shader writes.
    DONUT_API void Donut_SetTriangleBlasGeometryVertexBuffer(TriangleBlas* triangleBlas, int geometryIndex, nvrhi::IBuffer* vertexBuffer)
    {
        auto& triangles = triangleBlas->desc.bottomLevelGeometries[geometryIndex].geometryData.triangles;
        triangles.vertexBuffer = vertexBuffer;
        triangles.vertexOffset = 0;
    }

    // For Donut_AddTopLevelASInstanceWithTransform; valid as long as the BLAS.
    DONUT_API nvrhi::rt::IAccelStruct* Donut_GetTriangleBlasAccelStruct(TriangleBlas* triangleBlas)
    {
        return triangleBlas->accelStruct.Get();
    }

    // Creates a bottom-level acceleration structure of opaque triangles (R32_UINT indices,
    // RGB32_FLOAT vertices) and records its build into an open command list.
    DONUT_API nvrhi::rt::IAccelStruct* Donut_BuildTriangleBLAS(App* app, nvrhi::ICommandList* commandList, nvrhi::IBuffer* indexBuffer, int indexCount,
        nvrhi::IBuffer* vertexBuffer, int vertexCount)
    {
        nvrhi::rt::GeometryDesc geometry;
        auto& triangles = geometry.geometryData.triangles;
        triangles.indexBuffer = indexBuffer;
        triangles.vertexBuffer = vertexBuffer;
        triangles.indexFormat = nvrhi::Format::R32_UINT;
        triangles.indexCount = static_cast<uint32_t>(indexCount);
        triangles.vertexFormat = nvrhi::Format::RGB32_FLOAT;
        triangles.vertexStride = sizeof(float) * 3;
        triangles.vertexCount = static_cast<uint32_t>(vertexCount);
        geometry.geometryType = nvrhi::rt::GeometryType::Triangles;
        geometry.flags = nvrhi::rt::GeometryFlags::Opaque;

        nvrhi::rt::AccelStructDesc desc;
        desc.isTopLevel = false;
        desc.bottomLevelGeometries.push_back(geometry);

        App* a = app;
        nvrhi::rt::AccelStructHandle blas = a->device()->createAccelStruct(desc);
        if (!blas)
            return nullptr;
        nvrhi::utils::BuildBottomLevelAccelStruct(commandList, blas, desc);
        return a->Own(blas);
    }

    // Creates a top-level acceleration structure holding one instance of bottomLevelAS (identity
    // transform, mask 1, counter-clockwise front faces) and records its build into an open
    // command list.
    DONUT_API nvrhi::rt::IAccelStruct* Donut_BuildSingleInstanceTLAS(App* app, nvrhi::ICommandList* commandList, nvrhi::rt::IAccelStruct* bottomLevelAS)
    {
        nvrhi::rt::AccelStructDesc desc;
        desc.isTopLevel = true;
        desc.topLevelMaxInstances = 1;

        App* a = app;
        nvrhi::rt::AccelStructHandle tlas = a->device()->createAccelStruct(desc);
        if (!tlas)
            return nullptr;

        nvrhi::rt::InstanceDesc instance;
        instance.bottomLevelAS = bottomLevelAS;
        instance.instanceMask = 1;
        instance.flags = nvrhi::rt::InstanceFlags::TriangleFrontCounterclockwise;
        const float identity[12] = { 1, 0, 0, 0,   0, 1, 0, 0,   0, 0, 1, 0 };
        memcpy(instance.transform, identity, sizeof(identity));

        commandList->buildTopLevelAccelStruct(tlas, &instance, 1);
        return a->Own(tlas);
    }

    // RGBA8_UNORM texture of the frame's size that shaders write as RWTexture2D<float4>; show
    // it with Donut_BlitTexture. Returns null on failure.
    DONUT_API nvrhi::ITexture* Donut_CreateUAVTextureForFrameWithFormat(App* app, FrameContext* frame, const char* debugName, int format);

    DONUT_API nvrhi::ITexture* Donut_CreateUAVTextureForFrame(App* app, FrameContext* frame, const char* debugName)
    {
        return Donut_CreateUAVTextureForFrameWithFormat(app, frame, debugName, static_cast<int>(nvrhi::Format::RGBA8_UNORM));
    }

    // Same, in `format` (an nvrhi::Format value).
    DONUT_API nvrhi::ITexture* Donut_CreateUAVTextureForFrameWithFormat(App* app, FrameContext* frame, const char* debugName, int format)
    {
        nvrhi::TextureDesc desc = frame->framebuffer->getDesc().colorAttachments[0].texture->getDesc();
        desc.isUAV = true;
        desc.isRenderTarget = false;
        desc.initialState = nvrhi::ResourceStates::UnorderedAccess;
        desc.keepInitialState = true;
        desc.format = static_cast<nvrhi::Format>(format);
        desc.debugName = debugName;

        App* a = app;
        return a->Own(a->device()->createTexture(desc));
    }

    // Same, in the back buffer's format without sRGB (RGBA8_UNORM with D3D12, BGRA8_UNORM with
    // Vulkan): Donut_CopyTextureToFrame copies it to the back buffer bit for bit.
    DONUT_API nvrhi::ITexture* Donut_CreateUAVTextureForFrameCopy(App* app, FrameContext* frame, const char* debugName)
    {
        nvrhi::Format format = frame->framebuffer->getDesc().colorAttachments[0].texture->getDesc().format;
        if (format == nvrhi::Format::SRGBA8_UNORM)
            format = nvrhi::Format::RGBA8_UNORM;
        else if (format == nvrhi::Format::SBGRA8_UNORM)
            format = nvrhi::Format::BGRA8_UNORM;
        return Donut_CreateUAVTextureForFrameWithFormat(app, frame, debugName, static_cast<int>(format));
    }

    // Triangle-list pipeline without depth test, for the frame's framebuffer layout; recreate it
    // after the back buffer is resized. Returns null on failure.
    DONUT_API nvrhi::IGraphicsPipeline* Donut_CreateGraphicsPipeline(App* app, FrameContext* frame, nvrhi::IShader* vertexShader, nvrhi::IShader* pixelShader)
    {
        nvrhi::GraphicsPipelineDesc desc;
        desc.VS = vertexShader;
        desc.PS = pixelShader;
        desc.primType = nvrhi::PrimitiveType::TriangleList;
        desc.renderState.depthStencilState.depthTestEnable = false;

        App* a = app;
        nvrhi::GraphicsPipelineHandle pipeline = a->device()->createGraphicsPipeline(
            desc, frame->framebuffer->getFramebufferInfo());
        return a->Own(pipeline);
    }

    // Specializes one constant ([[vk::constant_id(constantId)]] in HLSL) of a SPIR-V shader;
    // requires nvrhi::Feature::ShaderSpecializations (Vulkan only). Returns null on failure.
    DONUT_API nvrhi::IShader* Donut_SpecializeShaderFloat(App* app, nvrhi::IShader* shader, int constantId, double value)
    {
        const nvrhi::ShaderSpecialization constant =
            nvrhi::ShaderSpecialization::Float(static_cast<uint32_t>(constantId), float(value));
        App* a = app;
        nvrhi::ShaderHandle specialized = a->device()->createShaderSpecialization(
            shader, &constant, 1);
        return a->Own(specialized);
    }

    // As above, for a uint constant; value's bits are used as-is.
    DONUT_API nvrhi::IShader* Donut_SpecializeShaderUInt(App* app, nvrhi::IShader* shader, int constantId, int value)
    {
        const nvrhi::ShaderSpecialization constant =
            nvrhi::ShaderSpecialization::UInt32(static_cast<uint32_t>(constantId), static_cast<uint32_t>(value));
        App* a = app;
        nvrhi::ShaderHandle specialized = a->device()->createShaderSpecialization(
            shader, &constant, 1);
        return a->Own(specialized);
    }

    // Amplification + mesh + pixel shader pipeline (triangle list, no depth test) for the frame's
    // framebuffer layout; recreate it after the back buffer is resized. Requires
    // nvrhi::Feature::Meshlets. Returns null on failure.
    DONUT_API nvrhi::IMeshletPipeline* Donut_CreateMeshletPipeline(App* app, FrameContext* frame, nvrhi::IShader* amplificationShader, nvrhi::IShader* meshShader, nvrhi::IShader* pixelShader)
    {
        nvrhi::MeshletPipelineDesc desc;
        desc.AS = amplificationShader;
        desc.MS = meshShader;
        desc.PS = pixelShader;
        desc.primType = nvrhi::PrimitiveType::TriangleList;
        desc.renderState.depthStencilState.depthTestEnable = false;

        App* a = app;
        nvrhi::MeshletPipelineHandle pipeline = a->device()->createMeshletPipeline(
            desc, frame->framebuffer->getFramebufferInfo());
        return a->Own(pipeline);
    }

    // Safe to call while the GPU may still use the resource: the command lists using it hold it
    // until the GPU has finished them (executed ones through the app, Donut_ExecuteCommandList).
    DONUT_API void Donut_ReleaseResource(App* app, nvrhi::IResource* resource)
    {
        app->resources.erase(resource);
    }

    // Typed buffer (Buffer<...>) of byteSize bytes in `format`, filled with Donut_WriteBuffer. Null on failure.
    DONUT_API nvrhi::IBuffer* Donut_CreateTypedBuffer(App* app, int format, int byteSize, const char* debugName)
    {
        auto desc = nvrhi::BufferDesc()
            .setByteSize(static_cast<uint64_t>(byteSize))
            .setFormat(static_cast<nvrhi::Format>(format))
            .setCanHaveTypedViews(true)
            .setDebugName(debugName)
            .setInitialState(nvrhi::ResourceStates::ShaderResource)
            .setKeepInitialState(true);
        App* a = app;
        return a->Own(a->device()->createBuffer(desc));
    }

    // Typed buffer of elementCount R32_UINT values. writable != 0: a UAV the GPU writes to;
    // otherwise shader-readable only, filled with Donut_WriteBuffer. Returns null on failure.
    DONUT_API nvrhi::IBuffer* Donut_CreateUIntBuffer(App* app, int elementCount, int writable, const char* debugName)
    {
        auto desc = nvrhi::BufferDesc()
            .setByteSize(sizeof(uint32_t) * static_cast<uint64_t>(elementCount))
            .setCanHaveTypedViews(true)
            .setCanHaveUAVs(writable != 0)
            .setFormat(nvrhi::Format::R32_UINT)
            .setDebugName(debugName)
            .setInitialState(writable ? nvrhi::ResourceStates::UnorderedAccess : nvrhi::ResourceStates::CopyDest)
            .setKeepInitialState(true);

        App* a = app;
        return a->Own(a->device()->createBuffer(desc));
    }

    // CPU-readable buffer to copy GPU results into; read it with Donut_ReadBuffer. Returns null
    // on failure.
    DONUT_API nvrhi::IBuffer* Donut_CreateReadbackBuffer(App* app, int byteSize, const char* debugName)
    {
        auto desc = nvrhi::BufferDesc()
            .setByteSize(static_cast<uint64_t>(byteSize))
            .setCpuAccess(nvrhi::CpuAccessMode::Read)
            .setDebugName(debugName)
            .setInitialState(nvrhi::ResourceStates::CopyDest)
            .setKeepInitialState(true);

        App* a = app;
        return a->Own(a->device()->createBuffer(desc));
    }

    // Copies byteSize bytes of a readback buffer to dst, after the GPU work writing it has
    // finished (see Donut_WaitForIdle). Returns 0 if the buffer can't be mapped.
    DONUT_API int Donut_ReadBuffer(App* app, nvrhi::IBuffer* readbackBuffer, void* dst, int byteSize)
    {
        nvrhi::IDevice* device = app->device();
        const void* data = device->mapBuffer(readbackBuffer, nvrhi::CpuAccessMode::Read);
        if (!data)
            return 0;
        memcpy(dst, data, static_cast<size_t>(byteSize));
        device->unmapBuffer(readbackBuffer);
        return 1;
    }

    // Copies a level of a texture to dst (at most byteSize bytes), its rows (of 4 x 4 blocks for
    // block-compressed formats) packed, through a staging texture and a command list of its own
    // that it waits for: call it while no other immediate command list is open. Not for the
    // texture cache's textures (permanently shader resources). Returns the bytes copied, 0 on
    // failure.
    DONUT_API int Donut_ReadTextureLevel(App* app, nvrhi::ITexture* texture, int mipLevel, void* dst, int byteSize)
    {
        nvrhi::IDevice* device = app->device();
        auto* source = texture;
        const nvrhi::TextureDesc& sourceDesc = source->getDesc();

        const nvrhi::FormatInfo& info = nvrhi::getFormatInfo(sourceDesc.format);
        const uint32_t blockSize = std::max<uint32_t>(info.blockSize, 1);
        const uint32_t levelWidth = std::max(sourceDesc.width >> mipLevel, 1u);
        const uint32_t levelHeight = std::max(sourceDesc.height >> mipLevel, 1u);

        // A staging texture of the whole texture, the level copied into the same level: D3D12 and
        // D3D11 can't describe a block-compressed texture smaller than a block (2x2, 1x1) on its own.
        nvrhi::TextureDesc stagingDesc = sourceDesc;
        stagingDesc.isRenderTarget = false;
        stagingDesc.isUAV = false;
        stagingDesc.isTypeless = false;
        stagingDesc.initialState = nvrhi::ResourceStates::CopyDest;
        stagingDesc.keepInitialState = true;
        stagingDesc.debugName = "ReadTextureLevel";
        nvrhi::StagingTextureHandle staging = device->createStagingTexture(stagingDesc, nvrhi::CpuAccessMode::Read);
        if (!staging)
            return 0;

        nvrhi::TextureSlice slice;
        slice.mipLevel = static_cast<uint32_t>(mipLevel);
        // D3D copies block-compressed levels in whole blocks (a 2x2 box of a 2x2 level removed the
        // D3D12 device, and copied nothing on D3D11); Vulkan wants the level's own size.
        if (device->getGraphicsAPI() != nvrhi::GraphicsAPI::VULKAN)
        {
            slice.width = (levelWidth + blockSize - 1) / blockSize * blockSize;
            slice.height = (levelHeight + blockSize - 1) / blockSize * blockSize;
        }
        nvrhi::CommandListHandle commandList = device->createCommandList();
        commandList->open();
        commandList->copyTexture(staging, slice, source, slice);
        commandList->close();
        device->executeCommandList(commandList);
        WaitForIdleSynchronized(device);

        size_t rowPitch = 0;
        const auto* data = static_cast<const uint8_t*>(device->mapStagingTexture(staging, slice,
            nvrhi::CpuAccessMode::Read, &rowPitch));
        if (!data)
            return 0;

        // Rows of texels, or of blocks.
        const uint32_t rows = (levelHeight + blockSize - 1) / blockSize;
        const size_t rowBytes = size_t((levelWidth + blockSize - 1) / blockSize) * info.bytesPerBlock;
        size_t copied = 0;
        for (uint32_t row = 0; row < rows && copied + rowBytes <= size_t(byteSize); ++row)
        {
            memcpy(static_cast<uint8_t*>(dst) + copied, data + row * rowPitch, rowBytes);
            copied += rowBytes;
        }
        device->unmapStagingTexture(staging);
        return static_cast<int>(copied);
    }

    // Saves the current back buffer (in test mode after Donut_RunApp, the last frame's) as an image
    // file, its format from the extension (.png, .bmp, .tga, .jpg). 8-bit RGBA and BGRA back buffers
    // go to PNG files as their bytes are (Donut's SaveTextureToFile would blit BGRA into sRGB),
    // but opaque. Not in a render callback.
    DONUT_API int Donut_SaveBackBufferToFile(App* app, const char* path)
    {
        nvrhi::ITexture* backBuffer = app->offscreen ? app->offscreen->textures[app->offscreen->current].Get()
            : app->deviceManager->GetBackBuffer(app->deviceManager->GetCurrentBackBufferIndex());
        const nvrhi::TextureDesc& desc = backBuffer->getDesc();
        const bool bgra = desc.format == nvrhi::Format::BGRA8_UNORM || desc.format == nvrhi::Format::SBGRA8_UNORM;
        const bool rgba = desc.format == nvrhi::Format::RGBA8_UNORM || desc.format == nvrhi::Format::SRGBA8_UNORM;
        const std::string name = path;
        if ((bgra || rgba) && name.size() > 4 && name.compare(name.size() - 4, 4, ".png") == 0)
        {
            std::vector<uint8_t> pixels(size_t(desc.width) * desc.height * 4);
            if (!Donut_ReadTextureLevel(app, backBuffer, 0, pixels.data(), int(pixels.size())))
                return 0;
            if (bgra)
                for (size_t i = 0; i < pixels.size(); i += 4)
                    std::swap(pixels[i], pixels[i + 2]);
            // Opaque, as the swap chain presents it: its alpha is whatever the passes' blending left
            // (ImGui's takes it to about 0 under its windows and text, which viewers then show
            // over white, the text as solid blocks).
            for (size_t i = 3; i < pixels.size(); i += 4)
                pixels[i] = 255;
            return stbi_write_png(path, int(desc.width), int(desc.height), 4, pixels.data(), int(desc.width) * 4) != 0 ? 1 : 0;
        }
        return donut::engine::SaveTextureToFile(app->device(), app->commonPasses(), backBuffer,
            nvrhi::ResourceStates::RenderTarget, path) ? 1 : 0;
    }

    // The current back buffer's pixels (in test mode after Donut_RunApp, the last frame's), one int
    // each with red in the low byte (0xAABBGGRR; BGRA back buffers swapped), row by row into dst
    // (pixelCount ints, at least width * height); R10G10B10A2 back buffers (AppOption_HdrBackBuffer)
    // as their channels' top 8 bits. 0 on failure or for back buffers of other formats.
    DONUT_API int Donut_ReadBackBufferRGBA8(App* app, int* dst, int pixelCount)
    {
        nvrhi::ITexture* backBuffer = app->offscreen ? app->offscreen->textures[app->offscreen->current].Get()
            : app->deviceManager->GetBackBuffer(app->deviceManager->GetCurrentBackBufferIndex());
        const nvrhi::TextureDesc& desc = backBuffer->getDesc();
        const bool bgra = desc.format == nvrhi::Format::BGRA8_UNORM || desc.format == nvrhi::Format::SBGRA8_UNORM;
        const bool rgba = desc.format == nvrhi::Format::RGBA8_UNORM || desc.format == nvrhi::Format::SRGBA8_UNORM;
        const bool rgb10 = desc.format == nvrhi::Format::R10G10B10A2_UNORM;
        const int count = int(desc.width * desc.height);
        if ((!bgra && !rgba && !rgb10) || pixelCount < count)
            return 0;
        if (!Donut_ReadTextureLevel(app, backBuffer, 0, dst, count * 4))
            return 0;
        if (rgb10)
        {
            auto* words = reinterpret_cast<uint32_t*>(dst);
            for (int i = 0; i < count; i++)
            {
                const uint32_t v = words[i];
                words[i] = ((v >> 2) & 0xFFu) | (((v >> 12) & 0xFFu) << 8) | (((v >> 22) & 0xFFu) << 16)
                    | ((v >> 30) * 85u << 24);
            }
        }
        if (bgra)
        {
            auto* bytes = reinterpret_cast<uint8_t*>(dst);
            for (int i = 0; i < count; i++)
                std::swap(bytes[i * 4], bytes[i * 4 + 2]);
        }
        return 1;
    }

    // Ends an example's test (after Donut_RunApp in test mode): saves the last frame to the file
    // -testOutput named, if any; prints "Test PASSED" if failure is empty, else "Test FAILED:
    // <failure>"; returns the exit code, 0 or 1.
    DONUT_API int Donut_FinishTest(App* app, const char* failure)
    {
        if (!g_TestOutput.empty() && !Donut_SaveBackBufferToFile(app, g_TestOutput.c_str()))
            printf("Cannot save the frame to %s\n", g_TestOutput.c_str());
        if (!failure || !*failure)
        {
            printf("Test PASSED\n");
            return 0;
        }
        printf("Test FAILED: %s\n", failure);
        return 1;
    }

    // Binding set descriptions are built up with the Donut_Bind* functions below and then
    // consumed (freed) by Donut_CreateBindingSet.
    DONUT_API nvrhi::BindingSetDesc* Donut_CreateBindingSetDesc()
    {
        return new nvrhi::BindingSetDesc();
    }

    // Buffer created by Donut_CreateUIntBuffer, read by the shader as Buffer<uint> at t<slot>.
    DONUT_API void Donut_BindTypedBufferSRV(nvrhi::BindingSetDesc* bindingSetDesc, int slot, nvrhi::IBuffer* buffer)
    {
        bindingSetDesc->addItem(
            nvrhi::BindingSetItem::TypedBuffer_SRV(static_cast<uint32_t>(slot), buffer));
    }

    // Writable buffer created by Donut_CreateUIntBuffer, written by the shader as RWBuffer<uint>
    // at u<slot>.
    DONUT_API void Donut_BindTypedBufferUAV(nvrhi::BindingSetDesc* bindingSetDesc, int slot, nvrhi::IBuffer* buffer)
    {
        bindingSetDesc->addItem(
            nvrhi::BindingSetItem::TypedBuffer_UAV(static_cast<uint32_t>(slot), buffer));
    }

    // An empty RWBuffer<T> at u<slot>: the slot the NVAPI shader extensions use (the pipeline's
    // Donut_RtPipelineSetHlslExtensionsUAV), which no buffer backs.
    DONUT_API void Donut_BindNullTypedBufferUAV(nvrhi::BindingSetDesc* bindingSetDesc, int slot)
    {
        bindingSetDesc->addItem(
            nvrhi::BindingSetItem::TypedBuffer_UAV(static_cast<uint32_t>(slot), nullptr));
    }

    // Creates a binding set, and a matching layout (in register space 0) visible to the stages
    // in shaderType (nvrhi::ShaderType bits), from a description, which it frees. Returns null
    // on failure.
    DONUT_API nvrhi::IBindingSet* Donut_CreateBindingSet(App* app, nvrhi::BindingSetDesc* bindingSetDesc, int shaderType)
    {
        std::unique_ptr<nvrhi::BindingSetDesc> desc(bindingSetDesc);

        nvrhi::BindingLayoutHandle layout;
        nvrhi::BindingSetHandle bindingSet;
        App* a = app;
        if (!nvrhi::utils::CreateBindingSetAndLayout(a->device(), static_cast<nvrhi::ShaderType>(shaderType),
                0, *desc, layout, bindingSet))
            return nullptr;

        // The binding set keeps its layout alive; pipelines get it from the set.
        return a->Own(bindingSet);
    }

    // Texture created by Donut_CreateUAVTextureForFrame, written by the shader as
    // RWTexture2D<float4> at u<slot>.
    DONUT_API void Donut_BindTextureUAV(nvrhi::BindingSetDesc* bindingSetDesc, int slot, nvrhi::ITexture* texture)
    {
        bindingSetDesc->addItem(
            nvrhi::BindingSetItem::Texture_UAV(static_cast<uint32_t>(slot), texture));
    }

    // Top-level acceleration structure, read by the shader as RaytracingAccelerationStructure
    // at t<slot>.
    DONUT_API void Donut_BindAccelStruct(nvrhi::BindingSetDesc* bindingSetDesc, int slot, nvrhi::rt::IAccelStruct* accelStruct)
    {
        bindingSetDesc->addItem(
            nvrhi::BindingSetItem::RayTracingAccelStruct(static_cast<uint32_t>(slot),
                accelStruct));
    }

    // A partitioned TLAS (core/ptlas.cpp) by the buffer it was built into.
    DONUT_API void Donut_BindPartitionedAccelStruct(nvrhi::BindingSetDesc* bindingSetDesc, int slot, nvrhi::IBuffer* buffer)
    {
        bindingSetDesc->addItem(
            nvrhi::BindingSetItem::RayTracingPartitionedAccelStruct(static_cast<uint32_t>(slot), buffer));
    }

    // Creates a binding set for an existing layout (see Donut_CreateBindingLayout) from a
    // description, which it frees. Returns null on failure.
    DONUT_API nvrhi::IBindingSet* Donut_CreateBindingSetForLayout(App* app, nvrhi::BindingSetDesc* bindingSetDesc, nvrhi::IBindingLayout* bindingLayout)
    {
        std::unique_ptr<nvrhi::BindingSetDesc> desc(bindingSetDesc);
        App* a = app;
        return a->Own(a->device()->createBindingSet(*desc, bindingLayout));
    }

    // Binding layout descriptions, for when the layout is needed before the resources exist
    // (e.g. to create a pipeline); built up with the Donut_Layout* functions below, then
    // consumed (freed) by Donut_CreateBindingLayout.
    DONUT_API nvrhi::BindingLayoutDesc* Donut_CreateBindingLayoutDesc()
    {
        return new nvrhi::BindingLayoutDesc();
    }

    DONUT_API void Donut_LayoutTextureUAV(nvrhi::BindingLayoutDesc* bindingLayoutDesc, int slot)
    {
        bindingLayoutDesc->addItem(
            nvrhi::BindingLayoutItem::Texture_UAV(static_cast<uint32_t>(slot)));
    }

    DONUT_API void Donut_LayoutAccelStruct(nvrhi::BindingLayoutDesc* bindingLayoutDesc, int slot)
    {
        bindingLayoutDesc->addItem(
            nvrhi::BindingLayoutItem::RayTracingAccelStruct(static_cast<uint32_t>(slot)));
    }

    DONUT_API void Donut_LayoutPartitionedAccelStruct(nvrhi::BindingLayoutDesc* bindingLayoutDesc, int slot)
    {
        bindingLayoutDesc->addItem(
            nvrhi::BindingLayoutItem::RayTracingPartitionedAccelStruct(static_cast<uint32_t>(slot)));
    }

    DONUT_API void Donut_LayoutTextureSRV(nvrhi::BindingLayoutDesc* bindingLayoutDesc, int slot)
    {
        bindingLayoutDesc->addItem(
            nvrhi::BindingLayoutItem::Texture_SRV(static_cast<uint32_t>(slot)));
    }

    DONUT_API void Donut_LayoutStructuredBufferSRV(nvrhi::BindingLayoutDesc* bindingLayoutDesc, int slot)
    {
        bindingLayoutDesc->addItem(
            nvrhi::BindingLayoutItem::StructuredBuffer_SRV(static_cast<uint32_t>(slot)));
    }

    DONUT_API void Donut_LayoutSampler(nvrhi::BindingLayoutDesc* bindingLayoutDesc, int slot)
    {
        bindingLayoutDesc->addItem(
            nvrhi::BindingLayoutItem::Sampler(static_cast<uint32_t>(slot)));
    }

    // byteSize bytes of push constants (DECLARE_PUSH_CONSTANTS in HLSL) at b<slot>.
    DONUT_API void Donut_LayoutPushConstants(nvrhi::BindingLayoutDesc* bindingLayoutDesc, int slot, int byteSize)
    {
        bindingLayoutDesc->addItem(
            nvrhi::BindingLayoutItem::PushConstants(static_cast<uint32_t>(slot), static_cast<uint32_t>(byteSize)));
    }

    // For a buffer from Donut_CreateVolatileConstantBuffer.
    DONUT_API void Donut_LayoutVolatileConstantBuffer(nvrhi::BindingLayoutDesc* bindingLayoutDesc, int slot)
    {
        bindingLayoutDesc->addItem(
            nvrhi::BindingLayoutItem::VolatileConstantBuffer(static_cast<uint32_t>(slot)));
    }

    // Register space of the layout's items (D3D12 only; 0 by default).
    DONUT_API void Donut_SetBindingLayoutRegisterSpace(nvrhi::BindingLayoutDesc* bindingLayoutDesc, int space)
    {
        bindingLayoutDesc->registerSpace = static_cast<uint32_t>(space);
    }

    // Register space of the layout's items, on Vulkan too: there the space is the descriptor set,
    // so the layout must be the pipeline's binding layout of that index.
    DONUT_API void Donut_SetBindingLayoutDescriptorSet(nvrhi::BindingLayoutDesc* bindingLayoutDesc, int space)
    {
        bindingLayoutDesc->registerSpace = static_cast<uint32_t>(space);
        bindingLayoutDesc->registerSpaceIsDescriptorSet = true;
    }

    // The Vulkan binding numbers of the layout's registers: t<n> at shaderResource + n, and so on, as
    // the SPIR-V was compiled (ShaderMake's --tRegShift etc.; NVRHI's defaults are 0, 128, 256, 384).
    DONUT_API void Donut_SetBindingLayoutVulkanOffsets(nvrhi::BindingLayoutDesc* bindingLayoutDesc, int shaderResource, int sampler,
        int constantBuffer, int unorderedAccess)
    {
        bindingLayoutDesc->bindingOffsets = nvrhi::VulkanBindingOffsets()
            .setShaderResourceOffset(static_cast<uint32_t>(shaderResource))
            .setSamplerOffset(static_cast<uint32_t>(sampler))
            .setConstantBufferOffset(static_cast<uint32_t>(constantBuffer))
            .setUnorderedAccessViewOffset(static_cast<uint32_t>(unorderedAccess));
    }

    // RWBuffer<T> at u<slot>.
    DONUT_API void Donut_LayoutTypedBufferUAV(nvrhi::BindingLayoutDesc* bindingLayoutDesc, int slot)
    {
        bindingLayoutDesc->addItem(
            nvrhi::BindingLayoutItem::TypedBuffer_UAV(static_cast<uint32_t>(slot)));
    }

    // Buffer<T> at t<slot>.
    DONUT_API void Donut_LayoutTypedBufferSRV(nvrhi::BindingLayoutDesc* bindingLayoutDesc, int slot)
    {
        bindingLayoutDesc->addItem(
            nvrhi::BindingLayoutItem::TypedBuffer_SRV(static_cast<uint32_t>(slot)));
    }

    // A non-volatile cbuffer at b<slot>.
    DONUT_API void Donut_LayoutConstantBuffer(nvrhi::BindingLayoutDesc* bindingLayoutDesc, int slot)
    {
        bindingLayoutDesc->addItem(
            nvrhi::BindingLayoutItem::ConstantBuffer(static_cast<uint32_t>(slot)));
    }

    // RWStructuredBuffer at u<slot>.
    DONUT_API void Donut_LayoutStructuredBufferUAV(nvrhi::BindingLayoutDesc* bindingLayoutDesc, int slot)
    {
        bindingLayoutDesc->addItem(
            nvrhi::BindingLayoutItem::StructuredBuffer_UAV(static_cast<uint32_t>(slot)));
    }

    // ByteAddressBuffer at t<slot>.
    DONUT_API void Donut_LayoutRawBufferSRV(nvrhi::BindingLayoutDesc* bindingLayoutDesc, int slot)
    {
        bindingLayoutDesc->addItem(
            nvrhi::BindingLayoutItem::RawBuffer_SRV(static_cast<uint32_t>(slot)));
    }

    // RWByteAddressBuffer at u<slot>.
    DONUT_API void Donut_LayoutRawBufferUAV(nvrhi::BindingLayoutDesc* bindingLayoutDesc, int slot)
    {
        bindingLayoutDesc->addItem(
            nvrhi::BindingLayoutItem::RawBuffer_UAV(static_cast<uint32_t>(slot)));
    }

    // An array of `count` Texture2D at t<slot> (t<slot> .. t<slot + count - 1> on D3D12, one
    // binding on Vulkan); not on D3D11.
    DONUT_API void Donut_LayoutTextureSRVArray(nvrhi::BindingLayoutDesc* bindingLayoutDesc, int slot, int count)
    {
        bindingLayoutDesc->addItem(
            nvrhi::BindingLayoutItem::Texture_SRV(static_cast<uint32_t>(slot)).setSize(static_cast<uint32_t>(count)));
    }

    // Arrays of `count` buffers: ConstantBuffer<...> at b<slot>, ByteAddressBuffer and
    // StructuredBuffer<...> at t<slot> (b / t<slot> .. <slot + count - 1> on D3D12, one binding on
    // Vulkan); not on D3D11. Each element is bound with the matching Donut_Bind*ArrayElement.
    DONUT_API void Donut_LayoutConstantBufferArray(nvrhi::BindingLayoutDesc* bindingLayoutDesc, int slot, int count)
    {
        bindingLayoutDesc->addItem(
            nvrhi::BindingLayoutItem::ConstantBuffer(static_cast<uint32_t>(slot)).setSize(static_cast<uint32_t>(count)));
    }

    DONUT_API void Donut_LayoutRawBufferSRVArray(nvrhi::BindingLayoutDesc* bindingLayoutDesc, int slot, int count)
    {
        bindingLayoutDesc->addItem(
            nvrhi::BindingLayoutItem::RawBuffer_SRV(static_cast<uint32_t>(slot)).setSize(static_cast<uint32_t>(count)));
    }

    DONUT_API void Donut_LayoutStructuredBufferSRVArray(nvrhi::BindingLayoutDesc* bindingLayoutDesc, int slot, int count)
    {
        bindingLayoutDesc->addItem(
            nvrhi::BindingLayoutItem::StructuredBuffer_SRV(static_cast<uint32_t>(slot)).setSize(static_cast<uint32_t>(count)));
    }

    // Layout visible to the stages in shaderType (nvrhi::ShaderType bits), in register space 0
    // unless set with Donut_SetBindingLayoutRegisterSpace. Returns null on failure.
    DONUT_API nvrhi::IBindingLayout* Donut_CreateBindingLayout(App* app, nvrhi::BindingLayoutDesc* bindingLayoutDesc, int shaderType)
    {
        std::unique_ptr<nvrhi::BindingLayoutDesc> desc(bindingLayoutDesc);
        desc->visibility = static_cast<nvrhi::ShaderType>(shaderType);
        App* a = app;
        return a->Own(a->device()->createBindingLayout(*desc));
    }

    // Compute pipeline with one binding layout (Donut_CreateBindingLayout). Returns null on failure.
    DONUT_API nvrhi::IComputePipeline* Donut_CreateComputePipelineWithLayout(App* app, nvrhi::IShader* computeShader, nvrhi::IBindingLayout* bindingLayout)
    {
        auto desc = nvrhi::ComputePipelineDesc()
            .setComputeShader(computeShader)
            .addBindingLayout(bindingLayout);

        App* a = app;
        return a->Own(a->device()->createComputePipeline(desc));
    }

    // Same, with a second binding layout (e.g. a bindless layout; null for none).
    DONUT_API nvrhi::IComputePipeline* Donut_CreateComputePipelineWithLayouts(App* app, nvrhi::IShader* computeShader, nvrhi::IBindingLayout* bindingLayout, nvrhi::IBindingLayout* secondBindingLayout)
    {
        auto desc = nvrhi::ComputePipelineDesc()
            .setComputeShader(computeShader)
            .addBindingLayout(bindingLayout);
        if (secondBindingLayout)
            desc.addBindingLayout(secondBindingLayout);

        App* a = app;
        return a->Own(a->device()->createComputePipeline(desc));
    }

    // Compute pipeline using the layout of bindingSet. Returns null on failure.
    DONUT_API nvrhi::IComputePipeline* Donut_CreateComputePipeline(App* app, nvrhi::IShader* computeShader, nvrhi::IBindingSet* bindingSet)
    {
        auto desc = nvrhi::ComputePipelineDesc()
            .setComputeShader(computeShader)
            .addBindingLayout(bindingSet->getLayout());

        App* a = app;
        return a->Own(a->device()->createComputePipeline(desc));
    }

    // Constant buffer for cbuffers, written with Donut_WriteBuffer. Bind slices of it (offsets
    // and sizes in multiples of 256 bytes) with Donut_BindConstantBuffer. Returns null on failure.
    DONUT_API nvrhi::IBuffer* Donut_CreateConstantBuffer(App* app, int byteSize, const char* debugName)
    {
        auto desc = nvrhi::utils::CreateStaticConstantBufferDesc(static_cast<uint32_t>(byteSize), debugName)
            .setInitialState(nvrhi::ResourceStates::ConstantBuffer)
            .setKeepInitialState(true);

        App* a = app;
        return a->Own(a->device()->createBuffer(desc));
    }

    // Constant buffer rewritten (with Donut_WriteBuffer) every time it's used, up to
    // c_MaxRenderPassConstantBufferVersions times per frame; bind it with
    // Donut_BindEntireConstantBuffer and Donut_LayoutVolatileConstantBuffer. Returns null on failure.
    DONUT_API nvrhi::IBuffer* Donut_CreateVolatileConstantBuffer(App* app, int byteSize, const char* debugName)
    {
        App* a = app;
        return a->Own(a->device()->createBuffer(nvrhi::utils::CreateVolatileConstantBufferDesc(
            static_cast<uint32_t>(byteSize), debugName, donut::engine::c_MaxRenderPassConstantBufferVersions)));
    }

    // Same, for a buffer rewritten more often: up to `maxVersions` writes in flight at once (on Vulkan,
    // across all the frames the GPU has not finished). Returns null on failure.
    DONUT_API nvrhi::IBuffer* Donut_CreateVolatileConstantBufferWithVersions(App* app, int byteSize, const char* debugName,
        int maxVersions)
    {
        App* a = app;
        return a->Own(a->device()->createBuffer(nvrhi::utils::CreateVolatileConstantBufferDesc(
            static_cast<uint32_t>(byteSize), debugName, static_cast<uint32_t>(maxVersions))));
    }

    // StructuredBuffer of `count` elements of `stride` bytes, for shaders to read (t registers),
    // filled with Donut_WriteBuffer. Returns null on failure.
    DONUT_API nvrhi::IBuffer* Donut_CreateStructuredBuffer(App* app, int stride, int count, const char* debugName)
    {
        auto desc = nvrhi::BufferDesc()
            .setByteSize(uint64_t(stride) * uint64_t(count))
            .setStructStride(static_cast<uint32_t>(stride))
            .setDebugName(debugName)
            .setInitialState(nvrhi::ResourceStates::ShaderResource)
            .setKeepInitialState(true);

        App* a = app;
        return a->Own(a->device()->createBuffer(desc));
    }

    // Same, that shaders can also write (RWStructuredBuffer, u registers).
    DONUT_API nvrhi::IBuffer* Donut_CreateRWStructuredBuffer(App* app, int stride, int count, const char* debugName)
    {
        auto desc = nvrhi::BufferDesc()
            .setByteSize(uint64_t(stride) * uint64_t(count))
            .setStructStride(static_cast<uint32_t>(stride))
            .setCanHaveUAVs(true)
            .setDebugName(debugName)
            .setInitialState(nvrhi::ResourceStates::UnorderedAccess)
            .setKeepInitialState(true);

        App* a = app;
        return a->Own(a->device()->createBuffer(desc));
    }

    // The arguments of `count` indexed indirect draws (nvrhi::DrawIndexedIndirectArguments, 20 bytes
    // each: index count, instance count, first index, vertex offset, first instance), filled with
    // Donut_WriteBuffer, that shaders can also write as a RWByteAddressBuffer (u registers).
    // Returns null on failure.
    DONUT_API nvrhi::IBuffer* Donut_CreateDrawIndexedIndirectBuffer(App* app, int count, const char* debugName)
    {
        auto desc = nvrhi::BufferDesc()
            .setByteSize(uint64_t(count) * sizeof(nvrhi::DrawIndexedIndirectArguments))
            .setIsDrawIndirectArgs(true)
            .setCanHaveUAVs(true)
            .setCanHaveRawViews(true)
            .setDebugName(debugName)
            .setInitialState(nvrhi::ResourceStates::IndirectArgument)
            .setKeepInitialState(true);

        App* a = app;
        return a->Own(a->device()->createBuffer(desc));
    }

    // Stores a buffer's GPU address (8 bytes; its device address on Vulkan) at dst, e.g. Ref of an
    // f32 array element, for shaders that write it through the address. 0 if it has none.
    DONUT_API void Donut_StoreBufferDeviceAddress(void* dst, nvrhi::IBuffer* buffer)
    {
        const uint64_t address = buffer->getGpuVirtualAddress();
        memcpy(dst, &address, sizeof(address));
    }

    // Before a dispatch whose shaders write a buffer through its device address, which NVRHI can't
    // see: marks the buffer as written by shaders (unordered access), so that its next use waits
    // for the writes, and the writes for its previous use.
    DONUT_API void Donut_SetBufferWrittenByShaders(nvrhi::ICommandList* commandList, nvrhi::IBuffer* buffer)
    {
        nvrhi::ICommandList* cl = commandList;
        cl->setBufferState(buffer, nvrhi::ResourceStates::UnorderedAccess);
        cl->commitBarriers();
    }

    // Stores an int's bits at dst (e.g. Ref of an f32 array element), for int / uint fields of
    // structures that TypeScript lays out as f32 arrays.
    DONUT_API void Donut_StoreInt32(void* dst, int value)
    {
        memcpy(dst, &value, sizeof(value));
    }

    // Vertex buffer with byteSize bytes of data (copied during the call), uploaded by an open
    // command list; the contents can't change afterwards. Returns null on failure.
    DONUT_API nvrhi::IBuffer* Donut_CreateStaticVertexBuffer(App* app, nvrhi::ICommandList* commandList, const void* data, int byteSize, const char* debugName)
    {
        return CreateStaticBuffer(app, commandList,
            nvrhi::BufferDesc().setIsVertexBuffer(true).setDebugName(debugName),
            nvrhi::ResourceStates::VertexBuffer, data, byteSize);
    }

    // A vertex buffer of byteSize bytes to write (Donut_WriteBuffer) as often as needed, e.g. per
    // frame. Returns null on failure.
    DONUT_API nvrhi::IBuffer* Donut_CreateDynamicVertexBuffer(App* app, int byteSize, const char* debugName)
    {
        auto desc = nvrhi::BufferDesc()
            .setByteSize(static_cast<uint64_t>(byteSize))
            .setIsVertexBuffer(true)
            .setInitialState(nvrhi::ResourceStates::VertexBuffer)
            .setKeepInitialState(true)
            .setDebugName(debugName);
        App* a = app;
        return a->Own(a->device()->createBuffer(desc));
    }

    // Same, that shaders can also read as a ByteAddressBuffer (t registers).
    DONUT_API nvrhi::IBuffer* Donut_CreateStaticRawVertexBuffer(App* app, nvrhi::ICommandList* commandList, const void* data, int byteSize, const char* debugName)
    {
        return CreateStaticBuffer(app, commandList,
            nvrhi::BufferDesc().setIsVertexBuffer(true).setCanHaveRawViews(true).setDebugName(debugName),
            nvrhi::ResourceStates::VertexBuffer | nvrhi::ResourceStates::ShaderResource, data, byteSize);
    }

    // A static vertex buffer (or index buffer if isIndexBuffer != 0) that shaders also read as a
    // ByteAddressBuffer and acceleration structure builds take as input: one copy of a mesh for
    // rasterization and ray tracing.
    DONUT_API nvrhi::IBuffer* Donut_CreateStaticGeometryBuffer(App* app, nvrhi::ICommandList* commandList, const void* data, int byteSize, bool isIndexBuffer,
        const char* debugName)
    {
        auto desc = nvrhi::BufferDesc().setCanHaveRawViews(true).setIsAccelStructBuildInput(true).setDebugName(debugName);
        if (isIndexBuffer)
            desc.setIsIndexBuffer(true);
        else
            desc.setIsVertexBuffer(true);
        const nvrhi::ResourceStates state = (isIndexBuffer ? nvrhi::ResourceStates::IndexBuffer : nvrhi::ResourceStates::VertexBuffer)
            | nvrhi::ResourceStates::ShaderResource | nvrhi::ResourceStates::AccelStructBuildInput;
        return CreateStaticBuffer(app, commandList, desc, state, data, byteSize);
    }

    // A static buffer of byteSize bytes of data for shaders to read: a StructuredBuffer of
    // structStride-byte elements if structStride > 0, else a ByteAddressBuffer (byteSize a multiple
    // of 4). Returns null on failure.
    DONUT_API nvrhi::IBuffer* Donut_CreateStaticShaderBuffer(App* app, nvrhi::ICommandList* commandList, const void* data, int byteSize, int structStride,
        const char* debugName)
    {
        auto desc = nvrhi::BufferDesc().setDebugName(debugName);
        if (structStride > 0)
            desc.setStructStride(static_cast<uint32_t>(structStride));
        else
            desc.setCanHaveRawViews(true);
        return CreateStaticBuffer(app, commandList, desc, nvrhi::ResourceStates::ShaderResource, data, byteSize);
    }

    // Same, for an index buffer.
    DONUT_API nvrhi::IBuffer* Donut_CreateStaticIndexBuffer(App* app, nvrhi::ICommandList* commandList, const void* data, int byteSize, const char* debugName)
    {
        return CreateStaticBuffer(app, commandList,
            nvrhi::BufferDesc().setIsIndexBuffer(true).setDebugName(debugName),
            nvrhi::ResourceStates::IndexBuffer, data, byteSize);
    }

    // The first primitive of a glTF file's first mesh (path relative to the executable's
    // directory), as the Vulkan-Samples framework's load_model reads it: positions, normals and
    // texture coordinates interleaved, 32-bit indices, the nodes' transforms ignored. Uploaded by
    // an open command list. Returns null (after logging why) on failure.
    DONUT_API GltfMesh* Donut_LoadGltfMesh(App* app, nvrhi::ICommandList* commandList, const char* path)
    {
        GltfFile file;
        if (!file.Read(path))
            return nullptr;
        const std::string& fileNameString = file.fileName;

        std::vector<float> vertices;
        std::vector<uint32_t> indices;
        if (file.data->meshes_count == 0 || file.data->meshes[0].primitives_count == 0
            || !ReadGltfPrimitive(file.data->meshes[0].primitives[0], vertices, indices))
        {
            donut::log::error("Cannot load an indexed mesh from %s", fileNameString.c_str());
            return nullptr;
        }

        App* a = app;
        auto mesh = std::make_shared<GltfMesh>();
        mesh->vertexBuffer = CreateStaticBuffer(a, commandList,
            nvrhi::BufferDesc().setIsVertexBuffer(true).setDebugName(fileNameString + " vertices"),
            nvrhi::ResourceStates::VertexBuffer, vertices.data(), static_cast<int>(vertices.size() * sizeof(float)));
        mesh->indexBuffer = CreateStaticBuffer(a, commandList,
            nvrhi::BufferDesc().setIsIndexBuffer(true).setDebugName(fileNameString + " indices"),
            nvrhi::ResourceStates::IndexBuffer, indices.data(), static_cast<int>(indices.size() * sizeof(uint32_t)));
        mesh->indexCount = static_cast<int>(indices.size());
        if (!mesh->vertexBuffer || !mesh->indexBuffer)
        {
            donut::log::error("Cannot create the buffers of %s", fileNameString.c_str());
            return nullptr;
        }
        return a->OwnObject(mesh);
    }

    // Valid as long as the mesh.
    DONUT_API nvrhi::IBuffer* Donut_GetGltfMeshVertexBuffer(GltfMesh* gltfMesh)
    {
        return gltfMesh->vertexBuffer.Get();
    }

    DONUT_API nvrhi::IBuffer* Donut_GetGltfMeshIndexBuffer(GltfMesh* gltfMesh)
    {
        return gltfMesh->indexBuffer.Get();
    }

    DONUT_API int Donut_GetGltfMeshIndexCount(GltfMesh* gltfMesh)
    {
        return gltfMesh->indexCount;
    }

    // A file's bytes (Donut_LoadBinaryFile).
    struct BinaryFile
    {
        std::vector<uint8_t> bytes;
    };

    // A file read whole (path relative to the executable's directory), for TypeScript to parse
    // (Donut_CopyBinaryFileBytes). Returns null (after logging why) on failure.
    DONUT_API BinaryFile* Donut_LoadBinaryFile(App* app, const char* path)
    {
        const std::filesystem::path filePath = GetExecutablePath().parent_path() / path;
        donut::vfs::NativeFileSystem fs;
        std::shared_ptr<donut::vfs::IBlob> blob = fs.readFile(filePath);
        if (!blob)
        {
            donut::log::error("Cannot read %s", filePath.generic_string().c_str());
            return nullptr;
        }
        auto file = std::make_shared<BinaryFile>();
        const auto* data = static_cast<const uint8_t*>(blob->data());
        file->bytes.assign(data, data + blob->size());
        return app->OwnObject(file);
    }

    // The file's bytes, valid as long as the file, e.g. for Donut_TranscodeKtx2.
    DONUT_API const void* Donut_GetBinaryFileData(BinaryFile* binaryFile)
    {
        return binaryFile->bytes.data();
    }

    DONUT_API int Donut_GetBinaryFileSize(BinaryFile* binaryFile)
    {
        return static_cast<int>(binaryFile->bytes.size());
    }

    // Bytes [offset, offset + count) into dst, one int (0..255) each, e.g. Ref of an int array
    // element; those past the end of the file as 0.
    DONUT_API void Donut_CopyBinaryFileBytes(BinaryFile* binaryFile, int offset, int count, int* dst)
    {
        const std::vector<uint8_t>& bytes = binaryFile->bytes;
        for (int i = 0; i < count; i++)
        {
            const size_t index = size_t(offset) + size_t(i);
            dst[i] = index < bytes.size() ? bytes[index] : 0;
        }
    }

    // count little-endian 32-bit values from byte offset into dst (Ref of an int array element),
    // as ints; those past the end of the file as 0.
    DONUT_API void Donut_CopyBinaryFileUInts(BinaryFile* binaryFile, int offset, int count, int* dst)
    {
        const std::vector<uint8_t>& bytes = binaryFile->bytes;
        for (int i = 0; i < count; i++)
        {
            const size_t index = size_t(offset) + size_t(i) * 4;
            uint32_t value = 0;
            if (index + 4 <= bytes.size())
                memcpy(&value, &bytes[index], 4);
            dst[i] = static_cast<int>(value);
        }
    }

    // byteSize bytes of the file from fileOffset into a buffer at bufferOffset, copied during the
    // call into an open command list (e.g. a model's vertices from the middle of its file).
    DONUT_API void Donut_WriteBufferFromBinaryFile(BinaryFile* binaryFile, nvrhi::ICommandList* commandList, nvrhi::IBuffer* buffer, int bufferOffset,
        int fileOffset, int byteSize)
    {
        const std::vector<uint8_t>& bytes = binaryFile->bytes;
        if (fileOffset < 0 || byteSize < 0 || size_t(fileOffset) + size_t(byteSize) > bytes.size())
        {
            donut::log::error("Donut_WriteBufferFromBinaryFile: bytes %d..%d are past the end of the file (%d bytes)",
                fileOffset, fileOffset + byteSize, int(bytes.size()));
            return;
        }
        commandList->writeBuffer(buffer, bytes.data() + fileOffset, size_t(byteSize),
            uint64_t(bufferOffset));
    }

    // A static vertex buffer (or index buffer if isIndexBuffer != 0) of byteSize bytes of the file
    // from fileOffset, uploaded by an open command list. Returns null (after logging why) on failure.
    DONUT_API nvrhi::IBuffer* Donut_CreateStaticBufferFromBinaryFile(App* app, nvrhi::ICommandList* commandList, BinaryFile* binaryFile,
        int fileOffset, int byteSize, bool isIndexBuffer, const char* debugName)
    {
        const std::vector<uint8_t>& bytes = binaryFile->bytes;
        if (fileOffset < 0 || byteSize <= 0 || size_t(fileOffset) + size_t(byteSize) > bytes.size())
        {
            donut::log::error("Donut_CreateStaticBufferFromBinaryFile: bytes %d..%d are past the end of the file (%d bytes)",
                fileOffset, fileOffset + byteSize, int(bytes.size()));
            return nullptr;
        }
        auto desc = nvrhi::BufferDesc().setDebugName(debugName);
        if (isIndexBuffer)
            desc.setIsIndexBuffer(true);
        else
            desc.setIsVertexBuffer(true);
        return CreateStaticBuffer(app, commandList, desc,
            isIndexBuffer ? nvrhi::ResourceStates::IndexBuffer : nvrhi::ResourceStates::VertexBuffer,
            bytes.data() + fileOffset, byteSize);
    }

    // Same, as Donut_CreateStaticGeometryBuffer's: also a ByteAddressBuffer for shaders and an
    // acceleration structure build input (its size rounded up to whole uints, the rest zeros).
    DONUT_API nvrhi::IBuffer* Donut_CreateStaticGeometryBufferFromBinaryFile(App* app, nvrhi::ICommandList* commandList,
        BinaryFile* binaryFile, int fileOffset, int byteSize, bool isIndexBuffer, const char* debugName)
    {
        const std::vector<uint8_t>& bytes = binaryFile->bytes;
        if (fileOffset < 0 || byteSize <= 0 || size_t(fileOffset) + size_t(byteSize) > bytes.size())
        {
            donut::log::error("Donut_CreateStaticGeometryBufferFromBinaryFile: bytes %d..%d are past the end of the file (%d bytes)",
                fileOffset, fileOffset + byteSize, int(bytes.size()));
            return nullptr;
        }
        std::vector<uint8_t> data(bytes.begin() + fileOffset, bytes.begin() + fileOffset + byteSize);
        data.resize((data.size() + 3) & ~size_t(3), 0);
        auto desc = nvrhi::BufferDesc().setCanHaveRawViews(true).setIsAccelStructBuildInput(true).setDebugName(debugName);
        if (isIndexBuffer)
            desc.setIsIndexBuffer(true);
        else
            desc.setIsVertexBuffer(true);
        const nvrhi::ResourceStates state = (isIndexBuffer ? nvrhi::ResourceStates::IndexBuffer : nvrhi::ResourceStates::VertexBuffer)
            | nvrhi::ResourceStates::ShaderResource | nvrhi::ResourceStates::AccelStructBuildInput;
        return CreateStaticBuffer(app, commandList, desc, state, data.data(), int(data.size()));
    }

    // A texture level (Donut_CreateTextureWithLevels) from the file's bytes at fileOffset, its rows
    // (of 4 x 4 blocks for block-compressed formats) rowPitch bytes apart, copied during the call
    // into an open command list.
    DONUT_API void Donut_WriteTextureLevelFromBinaryFile(BinaryFile* binaryFile, nvrhi::ICommandList* commandList, nvrhi::ITexture* texture, int mipLevel,
        int fileOffset, int rowPitch)
    {
        const std::vector<uint8_t>& bytes = binaryFile->bytes;
        const nvrhi::TextureDesc& desc = texture->getDesc();
        const nvrhi::FormatInfo& info = nvrhi::getFormatInfo(desc.format);
        const uint32_t height = std::max(desc.height >> mipLevel, 1u);
        const size_t rows = (height + info.blockSize - 1) / info.blockSize;
        if (fileOffset < 0 || rowPitch <= 0 || size_t(fileOffset) + rows * size_t(rowPitch) > bytes.size())
        {
            donut::log::error("Donut_WriteTextureLevelFromBinaryFile: %d rows of %d bytes from %d are past the end of the file (%d bytes)",
                int(rows), rowPitch, fileOffset, int(bytes.size()));
            return;
        }
        commandList->writeTexture(texture, 0, static_cast<uint32_t>(mipLevel), bytes.data() + fileOffset,
            static_cast<size_t>(rowPitch));
    }

    // The usage counts of an opacity micromap array by the triangles of a geometry
    // (Donut_SetTriangleBlasGeometryOpacityMicromap; Vulkan's BLAS builds need them): indexCount
    // OMM indices (indexFormat R16_UINT or R32_UINT; one per triangle, negative ones the special
    // fully opaque / transparent indices) at indexOffset of the file, indexing descCount per-OMM
    // descs (D3D12_RAYTRACING_OPACITY_MICROMAP_DESC, VkMicromapTriangleEXT: 32-bit data offset,
    // 16-bit subdivision level, 16-bit format) at descOffset. Writes up to maxEntries entries of
    // three ints (count, subdivision level, format) into dst; returns how many there are.
    DONUT_API int Donut_CountOpacityMicromapUsage(BinaryFile* binaryFile, int indexOffset, int indexCount, int indexFormat,
        int descOffset, int descCount, int* dst, int maxEntries)
    {
        const std::vector<uint8_t>& bytes = binaryFile->bytes;
        const bool index16 = static_cast<nvrhi::Format>(indexFormat) == nvrhi::Format::R16_UINT;
        const size_t indexSize = index16 ? 2 : 4;
        if (size_t(indexOffset) + size_t(indexCount) * indexSize > bytes.size()
            || size_t(descOffset) + size_t(descCount) * 8 > bytes.size())
        {
            donut::log::error("Donut_CountOpacityMicromapUsage: the indices or descs are past the end of the file");
            return 0;
        }
        std::map<std::pair<uint32_t, uint32_t>, uint32_t> counts;
        for (int i = 0; i < indexCount; i++)
        {
            int32_t index;
            if (index16)
            {
                int16_t value;
                memcpy(&value, &bytes[size_t(indexOffset) + size_t(i) * 2], 2);
                index = value;
            }
            else
            {
                memcpy(&index, &bytes[size_t(indexOffset) + size_t(i) * 4], 4);
            }
            if (index < 0 || index >= descCount)
                continue;
            uint16_t levelAndFormat[2];
            memcpy(levelAndFormat, &bytes[size_t(descOffset) + size_t(index) * 8 + 4], 4);
            counts[{ levelAndFormat[0], levelAndFormat[1] }]++;
        }
        int entries = 0;
        for (const auto& [key, count] : counts)
        {
            if (entries < maxEntries)
            {
                dst[entries * 3] = int(count);
                dst[entries * 3 + 1] = int(key.first);
                dst[entries * 3 + 2] = int(key.second);
            }
            entries++;
        }
        return entries;
    }

    // Writes byteSize bytes of data to a file (path as given: absolute, or relative to the current
    // directory). Returns 1 on success, 0 (after logging why) on failure.
    DONUT_API int Donut_WriteBinaryFile(const char* path, const void* data, int byteSize)
    {
        FILE* file = fopen(path, "wb");
        if (!file)
        {
            donut::log::error("Cannot write %s", path);
            return 0;
        }
        const size_t written = fwrite(data, 1, static_cast<size_t>(byteSize), file);
        fclose(file);
        return written == static_cast<size_t>(byteSize) ? 1 : 0;
    }

    // Every primitive of a glTF file's meshes (path relative to the executable's directory), in
    // mesh and primitive order, as the Vulkan-Samples framework's scene loader reads them into
    // submeshes: vertices as Donut_LoadGltfMesh's (in mesh space, the nodes' transforms
    // ignored), indices, and the base color image's URI. Kept on the CPU, to copy out with the
    // functions below. Returns null (after logging why) on failure.
    DONUT_API GltfModel* Donut_LoadGltfModel(App* app, const char* path)
    {
        GltfFile file;
        if (!file.Read(path))
            return nullptr;

        auto model = std::make_shared<GltfModel>();
        std::string error;
        if (!ReadGltfModel(file.data, *model, error))
        {
            donut::log::error("%s in %s", error.c_str(), file.fileName.c_str());
            return nullptr;
        }
        return app->OwnObject(model);
    }

    DONUT_API int Donut_GetGltfModelPrimitiveCount(GltfModel* gltfModel)
    {
        return static_cast<int>(gltfModel->primitives.size());
    }

    DONUT_API int Donut_GetGltfModelVertexCount(GltfModel* gltfModel, int primitive)
    {
        return static_cast<int>(gltfModel->primitives[primitive].vertices.size() / 8);
    }

    DONUT_API int Donut_GetGltfModelIndexCount(GltfModel* gltfModel, int primitive)
    {
        return static_cast<int>(gltfModel->primitives[primitive].indices.size());
    }

    // The elements of a primitive's vertex attribute named `name` (as in the file: "COLOR_0",
    // "KHR_gaussian_splatting:ROTATION"...); 0 if it has none.
    DONUT_API int Donut_GetGltfModelAttributeCount(GltfModel* gltfModel, int primitive, const char* name)
    {
        const auto& attributes = gltfModel->primitives[primitive].attributes;
        auto it = attributes.find(name);
        return it == attributes.end() || it->second.components == 0 ? 0
            : static_cast<int>(it->second.data.size() / size_t(it->second.components));
    }

    // Its floats per element (1 for SCALAR, 3 for VEC3...); 0 if it has none.
    DONUT_API int Donut_GetGltfModelAttributeComponents(GltfModel* gltfModel, int primitive, const char* name)
    {
        const auto& attributes = gltfModel->primitives[primitive].attributes;
        auto it = attributes.find(name);
        return it == attributes.end() ? 0 : it->second.components;
    }

    // Its elements as floats (normalized integers converted) into dst, e.g. Ref of an f32 array
    // element: count * components of them.
    DONUT_API void Donut_CopyGltfModelAttribute(GltfModel* gltfModel, int primitive, const char* name, float* dst)
    {
        const auto& attributes = gltfModel->primitives[primitive].attributes;
        auto it = attributes.find(name);
        if (it != attributes.end())
            memcpy(dst, it->second.data.data(), it->second.data.size() * sizeof(float));
    }

    // A primitive's vertices (8 floats each) into dst, e.g. Ref of an f32 array element.
    DONUT_API void Donut_CopyGltfModelVertices(GltfModel* gltfModel, int primitive, float* dst)
    {
        const std::vector<float>& vertices = gltfModel->primitives[primitive].vertices;
        memcpy(dst, vertices.data(), vertices.size() * sizeof(float));
    }

    // A primitive's indices into dst, e.g. Ref of an int array element.
    DONUT_API void Donut_CopyGltfModelIndices(GltfModel* gltfModel, int primitive, int* dst)
    {
        const std::vector<uint32_t>& indices = gltfModel->primitives[primitive].indices;
        memcpy(dst, indices.data(), indices.size() * sizeof(uint32_t));
    }

    // Valid as long as the model.
    DONUT_API const char* Donut_GetGltfModelBaseColorImage(GltfModel* gltfModel, int primitive)
    {
        return gltfModel->primitives[primitive].baseColorImage.c_str();
    }

    // A primitive's material's base color factor (RGBA) into dst (Ref of a `let` f32 array of 4).
    DONUT_API void Donut_CopyGltfModelBaseColorFactor(GltfModel* gltfModel, int primitive, float* dst)
    {
        memcpy(dst, gltfModel->primitives[primitive].baseColorFactor, 4 * sizeof(float));
    }

    // The name of a primitive's mesh ("" if it has none); valid as long as the model.
    DONUT_API const char* Donut_GetGltfModelMeshName(GltfModel* gltfModel, int primitive)
    {
        return gltfModel->primitives[primitive].meshName.c_str();
    }

    // The index of a primitive's mesh.
    DONUT_API int Donut_GetGltfModelPrimitiveMesh(GltfModel* gltfModel, int primitive)
    {
        return gltfModel->primitives[primitive].mesh;
    }

    // The alpha mode of a primitive's material: 0 opaque (also without a material), 1 mask, 2 blend.
    DONUT_API int Donut_GetGltfModelPrimitiveAlphaMode(GltfModel* gltfModel, int primitive)
    {
        return gltfModel->primitives[primitive].alphaMode;
    }

    // The nodes that instantiate meshes, in node order.
    // A primitive's material's texture (0 base color, 1 normal, 2 metallic-roughness) as an index
    // into the file's textures; -1 if it has none.
    DONUT_API int Donut_GetGltfModelMaterialTexture(GltfModel* gltfModel, int primitive, int which)
    {
        return gltfModel->primitives[primitive].materialTextures[which];
    }

    // A primitive's material's metallic (which 0) or roughness (1) factor.
    DONUT_API double Donut_GetGltfModelMaterialFactor(GltfModel* gltfModel, int primitive, int which)
    {
        const GltfModel::Primitive& p = gltfModel->primitives[primitive];
        return which == 0 ? p.metallicFactor : p.roughnessFactor;
    }

    // The file's textures, and a texture's image URI ("" if none).
    DONUT_API int Donut_GetGltfModelTextureCount(GltfModel* gltfModel)
    {
        return static_cast<int>(gltfModel->textureImages.size());
    }

    DONUT_API const char* Donut_GetGltfModelTextureImage(GltfModel* gltfModel, int texture)
    {
        return gltfModel->textureImages[texture].c_str();
    }

    DONUT_API int Donut_GetGltfModelNodeCount(GltfModel* gltfModel)
    {
        return static_cast<int>(gltfModel->nodes.size());
    }

    // The index of a node's mesh.
    DONUT_API int Donut_GetGltfModelNodeMesh(GltfModel* gltfModel, int node)
    {
        return gltfModel->nodes[node].mesh;
    }

    // A node's world transform (16 floats, column-major as glm) into dst, e.g. Ref of an f32 array
    // element.
    DONUT_API void Donut_CopyGltfModelNodeTransform(GltfModel* gltfModel, int node, float* dst)
    {
        memcpy(dst, gltfModel->nodes[node].transform, sizeof(float) * 16);
    }

    // An image file (path relative to the executable's directory) decoded with WIC into an RGBA8
    // texture, as DirectXTK's CreateWICTextureFromFile loads it (its JPEG decoder differs a little
    // from Donut's stb one): converted to 32bppRGBA with error diffusion, one level, and sRGB when
    // the file says so (a PNG's sRGB chunk or 2.2 gamma; others' System.Image.ColorSpace 1, e.g. a
    // JPEG's EXIF). Its upload is recorded into an open command list; it rests as a shader resource.
    // Windows only; null (after logging why) on failure.
    DONUT_API nvrhi::ITexture* Donut_LoadWicTexture(App* app, nvrhi::ICommandList* commandList, const char* path, const char* debugName)
    {
#ifdef _WIN32
        static bool comInitialized = false;
        if (!comInitialized)
        {
            CoInitializeEx(nullptr, COINIT_MULTITHREADED);
            comInitialized = true;
        }
        Microsoft::WRL::ComPtr<IWICImagingFactory> factory;
        if (FAILED(CoCreateInstance(CLSID_WICImagingFactory2, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&factory))))
        {
            donut::log::error("Cannot create the WIC imaging factory");
            return nullptr;
        }
        const std::filesystem::path fullPath = GetExecutablePath().parent_path() / path;
        Microsoft::WRL::ComPtr<IWICBitmapDecoder> decoder;
        Microsoft::WRL::ComPtr<IWICBitmapFrameDecode> frame;
        Microsoft::WRL::ComPtr<IWICFormatConverter> converter;
        UINT width = 0, height = 0;
        if (FAILED(factory->CreateDecoderFromFilename(fullPath.wstring().c_str(), nullptr, GENERIC_READ, WICDecodeMetadataCacheOnDemand, &decoder)) ||
            FAILED(decoder->GetFrame(0, &frame)) ||
            FAILED(frame->GetSize(&width, &height)) ||
            FAILED(factory->CreateFormatConverter(&converter)) ||
            FAILED(converter->Initialize(frame.Get(), GUID_WICPixelFormat32bppRGBA, WICBitmapDitherTypeErrorDiffusion, nullptr, 0, WICBitmapPaletteTypeMedianCut)))
        {
            donut::log::error("Cannot decode the image %s", fullPath.string().c_str());
            return nullptr;
        }
        std::vector<uint8_t> pixels(size_t(width) * height * 4);
        if (FAILED(converter->CopyPixels(nullptr, width * 4, static_cast<UINT>(pixels.size()), pixels.data())))
        {
            donut::log::error("Cannot decode the image %s", fullPath.string().c_str());
            return nullptr;
        }

        // DirectXTK's WIC_LOADER_DEFAULT sRGB rules.
        bool sRGB = false;
        Microsoft::WRL::ComPtr<IWICMetadataQueryReader> metadata;
        GUID container = {};
        if (SUCCEEDED(frame->GetMetadataQueryReader(&metadata)) && SUCCEEDED(metadata->GetContainerFormat(&container)))
        {
            PROPVARIANT value;
            PropVariantInit(&value);
            if (container == GUID_ContainerFormatPng)
            {
                if (SUCCEEDED(metadata->GetMetadataByName(L"/sRGB/RenderingIntent", &value)) && value.vt == VT_UI1)
                    sRGB = true;
                else if (SUCCEEDED(metadata->GetMetadataByName(L"/gAMA/ImageGamma", &value)) && value.vt == VT_UI4)
                    sRGB = value.uintVal == 45455;
            }
            else if (SUCCEEDED(metadata->GetMetadataByName(L"System.Image.ColorSpace", &value)) && value.vt == VT_UI2)
                sRGB = value.uiVal == 1;
            PropVariantClear(&value);
        }

        nvrhi::TextureDesc desc;
        desc.width = width;
        desc.height = height;
        desc.format = sRGB ? nvrhi::Format::SRGBA8_UNORM : nvrhi::Format::RGBA8_UNORM;
        desc.dimension = nvrhi::TextureDimension::Texture2D;
        desc.initialState = nvrhi::ResourceStates::ShaderResource;
        desc.keepInitialState = true;
        desc.debugName = debugName;
        App* a = app;
        nvrhi::TextureHandle texture = a->device()->createTexture(desc);
        if (!texture)
            return nullptr;
        commandList->writeTexture(texture, 0, 0, pixels.data(), size_t(width) * 4);
        return a->Own(texture);
#else
        donut::log::error("WIC needs Windows");
        return nullptr;
#endif
    }

    // Input layout descriptions are built up with Donut_AddVertexAttribute and then consumed
    // (freed) by Donut_CreateInputLayout.
    DONUT_API InputLayoutDesc* Donut_CreateInputLayoutDesc()
    {
        return new std::vector<nvrhi::VertexAttributeDesc>();
    }

    // A vertex shader input with semantic `name`, read from vertex buffer slot bufferIndex at
    // byte offset `offset` of each elementStride-byte element. format is an nvrhi::Format value.
    DONUT_API void Donut_AddVertexAttribute(InputLayoutDesc* inputLayoutDesc, const char* name, int format, int offset, int bufferIndex, int elementStride)
    {
        inputLayoutDesc->push_back(nvrhi::VertexAttributeDesc()
            .setName(name)
            .setFormat(static_cast<nvrhi::Format>(format))
            .setOffset(static_cast<uint32_t>(offset))
            .setBufferIndex(static_cast<uint32_t>(bufferIndex))
            .setElementStride(static_cast<uint32_t>(elementStride)));
    }

    // Same, read once per instance instead of once per vertex.
    DONUT_API void Donut_AddInstanceVertexAttribute(InputLayoutDesc* inputLayoutDesc, const char* name, int format, int offset, int bufferIndex, int elementStride)
    {
        inputLayoutDesc->push_back(nvrhi::VertexAttributeDesc()
            .setName(name)
            .setFormat(static_cast<nvrhi::Format>(format))
            .setOffset(static_cast<uint32_t>(offset))
            .setBufferIndex(static_cast<uint32_t>(bufferIndex))
            .setElementStride(static_cast<uint32_t>(elementStride))
            .setIsInstanced(true));
    }

    // Returns null on failure.
    DONUT_API nvrhi::IInputLayout* Donut_CreateInputLayout(App* app, InputLayoutDesc* inputLayoutDesc, nvrhi::IShader* vertexShader)
    {
        std::unique_ptr<std::vector<nvrhi::VertexAttributeDesc>> attributes(
            inputLayoutDesc);
        App* a = app;
        return a->Own(a->device()->createInputLayout(attributes->data(), static_cast<uint32_t>(attributes->size()),
            vertexShader));
    }

    // Loads an image file (path relative to the executable's directory) and records its upload
    // into an open command list; sRGB != 0 treats the data as sRGB. Returns null (after logging
    // why) if the file can't be loaded.
    DONUT_API nvrhi::ITexture* Donut_LoadTexture(App* app, nvrhi::ICommandList* commandList, const char* path, int sRGB)
    {
        App* a = app;
        donut::engine::TextureLoadOptions options;
        options.sRGBMode = donut::engine::SRGBModeFromBool(sRGB != 0);

        std::shared_ptr<donut::engine::LoadedTexture> texture = a->textureCache()->LoadTextureFromFile(
            GetExecutablePath().parent_path() / path, options, nullptr, commandList);
        if (!texture || !texture->texture)
            return nullptr;
        return a->Own(texture->texture);
    }

    // Donut_LoadTexture with the full mip chain: the texture cache blits each level from the one above
    // with CommonRenderPasses (box filtered, as WebGL/WebGPU generateMipmap gives three's textures).
    DONUT_API nvrhi::ITexture* Donut_LoadTextureWithMips(App* app, nvrhi::ICommandList* commandList, const char* path, int sRGB)
    {
        App* a = app;
        donut::engine::TextureLoadOptions options;
        options.sRGBMode = donut::engine::SRGBModeFromBool(sRGB != 0);

        std::shared_ptr<donut::engine::LoadedTexture> texture = a->textureCache()->LoadTextureFromFile(
            GetExecutablePath().parent_path() / path, options, a->commonPasses(), commandList);
        if (!texture || !texture->texture)
            return nullptr;
        return a->Own(texture->texture);
    }

    // Samplers shared through Donut's CommonRenderPasses (values of `which`).
    enum CommonSampler
    {
        CommonSampler_PointClamp = 0,
        CommonSampler_LinearClamp = 1,
        CommonSampler_LinearWrap = 2,
        CommonSampler_AnisotropicWrap = 3,
    };

    DONUT_API nvrhi::ISampler* Donut_GetCommonSampler(App* app, int which)
    {
        App* a = app;
        donut::engine::CommonRenderPasses* passes = a->commonPasses();
        switch (which)
        {
        case CommonSampler_PointClamp: return a->Own(passes->m_PointClampSampler);
        case CommonSampler_LinearClamp: return a->Own(passes->m_LinearClampSampler);
        case CommonSampler_LinearWrap: return a->Own(passes->m_LinearWrapSampler);
        case CommonSampler_AnisotropicWrap: return a->Own(passes->m_AnisotropicWrapSampler);
        default: return nullptr;
        }
    }

    // CommonRenderPasses' full-screen vertex shader (see resources.d.ts).
    DONUT_API nvrhi::IShader* Donut_GetFullscreenVertexShader(App* app)
    {
        return app->Own(app->commonPasses()->m_FullscreenVS);
    }

    // Makes the common samplers (point clamp, linear clamp and wrap, anisotropic wrap) again with a mip
    // level bias, e.g. for rendering below the display size and upscaling. The passes made afterwards use
    // them; those made before keep the old ones.
    DONUT_API void Donut_SetCommonSamplersMipBias(App* app, double mipBias)
    {
        donut::engine::CommonRenderPasses* passes = app->commonPasses();
        nvrhi::IDevice* device = app->device();
        auto rebias = [&](nvrhi::SamplerHandle& sampler)
        {
            nvrhi::SamplerDesc desc = sampler->getDesc();
            desc.mipBias = float(mipBias);
            sampler = device->createSampler(desc);
        };
        rebias(passes->m_PointClampSampler);
        rebias(passes->m_LinearClampSampler);
        rebias(passes->m_LinearWrapSampler);
        rebias(passes->m_AnisotropicWrapSampler);
    }

    // A sampler: linearFilter / linearMipFilter non-zero for linear filtering within / between
    // levels (point otherwise), wrap non-zero to repeat (clamp otherwise). Returns null on failure.
    DONUT_API nvrhi::ISampler* Donut_CreateSampler(App* app, int linearFilter, int linearMipFilter, int wrap)
    {
        auto desc = nvrhi::SamplerDesc()
            .setMinFilter(linearFilter != 0)
            .setMagFilter(linearFilter != 0)
            .setMipFilter(linearMipFilter != 0)
            .setAllAddressModes(wrap != 0 ? nvrhi::SamplerAddressMode::Wrap : nvrhi::SamplerAddressMode::Clamp);

        App* a = app;
        return a->Own(a->device()->createSampler(desc));
    }

    // A sampler by its whole description: linear (non-zero) or point filtering when minifying,
    // magnifying and between levels; the address mode of all coordinates (an
    // nvrhi::SamplerAddressMode value); a bias added to the level of detail, the range it's clamped
    // to (maxLod 0: level 0 only), and anisotropic filtering up to maxAnisotropy samples (1: off;
    // see Donut_GetMaxSamplerAnisotropy). Returns null on failure.
    DONUT_API nvrhi::ISampler* Donut_CreateSamplerWithDesc(App* app, int linearMin, int linearMag, int linearMip, int addressMode,
        double mipBias, double minLod, double maxLod, double maxAnisotropy)
    {
        auto desc = nvrhi::SamplerDesc()
            .setMinFilter(linearMin != 0)
            .setMagFilter(linearMag != 0)
            .setMipFilter(linearMip != 0)
            .setAllAddressModes(static_cast<nvrhi::SamplerAddressMode>(addressMode))
            .setMipBias(float(mipBias))
            .setLodRange(float(minLod), float(maxLod))
            .setMaxAnisotropy(float(maxAnisotropy));

        App* a = app;
        return a->Own(a->device()->createSampler(desc));
    }

    // A sampler whose coordinates outside [0, 1] read a border color (r, g, b, a): linear (non-zero)
    // or point filtering when minifying, magnifying and between levels, every level.
    DONUT_API nvrhi::ISampler* Donut_CreateBorderSampler(App* app, int linearMin, int linearMag, int linearMip, double r, double g,
        double b, double a)
    {
        auto desc = nvrhi::SamplerDesc()
            .setMinFilter(linearMin != 0)
            .setMagFilter(linearMag != 0)
            .setMipFilter(linearMip != 0)
            .setAllAddressModes(nvrhi::SamplerAddressMode::Border)
            .setBorderColor(nvrhi::Color(float(r), float(g), float(b), float(a)));

        App* owner = app;
        return owner->Own(owner->device()->createSampler(desc));
    }

    // The most samples anisotropic filtering can take: Vulkan's maxSamplerAnisotropy where the
    // device has samplerAnisotropy (1 without), 16 on D3D.
    DONUT_API double Donut_GetMaxSamplerAnisotropy(App* app)
    {
#if DONUT_WITH_VULKAN
        App* a = app;
        if (a->device()->getGraphicsAPI() == nvrhi::GraphicsAPI::VULKAN)
        {
            const vk::PhysicalDevice physicalDevice = DeviceManagerVKAccess::PhysicalDevice(
                static_cast<DeviceManager_VK*>(a->deviceManager.get()));
            if (!physicalDevice.getFeatures().samplerAnisotropy)
                return 1.0;
            return physicalDevice.getProperties().limits.maxSamplerAnisotropy;
        }
#endif
        (void)app;
        return 16.0;
    }

    // A comparison sampler (SamplerComparisonState) for depth textures: bilinear, clamped to the
    // edges. NVRHI fixes its comparison at "less": SampleCmp returns the filtered fraction of texels
    // whose depth is greater than the reference. Returns null on failure.
    DONUT_API nvrhi::ISampler* Donut_CreateComparisonSampler(App* app)
    {
        auto desc = nvrhi::SamplerDesc()
            .setAllFilters(true)
            .setAllAddressModes(nvrhi::SamplerAddressMode::Clamp)
            .setReductionType(nvrhi::SamplerReductionType::Comparison);

        App* a = app;
        return a->Own(a->device()->createSampler(desc));
    }

    // Same, its comparison func (nvrhi::ComparisonFunc's values), bilinear between texels and point
    // between levels (MiniEngine's shadow sampler: GreaterOrEqual for reversed depth).
    DONUT_API nvrhi::ISampler* Donut_CreateComparisonSamplerWithFunc(App* app, int func)
    {
        auto desc = nvrhi::SamplerDesc()
            .setMinFilter(true)
            .setMagFilter(true)
            .setMipFilter(false)
            .setAllAddressModes(nvrhi::SamplerAddressMode::Clamp)
            .setReductionType(nvrhi::SamplerReductionType::Comparison)
            .setComparisonFunc(nvrhi::ComparisonFunc(func));

        App* a = app;
        return a->Own(a->device()->createSampler(desc));
    }

    // cbuffer at b<slot>: byteSize bytes of a constant buffer starting at byteOffset (both
    // multiples of 256).
    DONUT_API void Donut_BindConstantBuffer(nvrhi::BindingSetDesc* bindingSetDesc, int slot, nvrhi::IBuffer* constantBuffer, int byteOffset, int byteSize)
    {
        bindingSetDesc->addItem(nvrhi::BindingSetItem::ConstantBuffer(
            static_cast<uint32_t>(slot), constantBuffer,
            nvrhi::BufferRange(static_cast<uint64_t>(byteOffset), static_cast<uint64_t>(byteSize))));
    }

    // StructuredBuffer at t<slot> (e.g. from Donut_GetSceneBuffer).
    DONUT_API void Donut_BindStructuredBufferSRV(nvrhi::BindingSetDesc* bindingSetDesc, int slot, nvrhi::IBuffer* buffer)
    {
        bindingSetDesc->addItem(
            nvrhi::BindingSetItem::StructuredBuffer_SRV(static_cast<uint32_t>(slot), buffer));
    }

    // A buffer from Donut_CreateRWStructuredBuffer, as RWStructuredBuffer at u<slot>.
    DONUT_API void Donut_BindStructuredBufferUAV(nvrhi::BindingSetDesc* bindingSetDesc, int slot, nvrhi::IBuffer* buffer)
    {
        bindingSetDesc->addItem(
            nvrhi::BindingSetItem::StructuredBuffer_UAV(static_cast<uint32_t>(slot), buffer));
    }

    // ByteAddressBuffer at t<slot>; the buffer must allow raw views.
    DONUT_API void Donut_BindRawBufferSRV(nvrhi::BindingSetDesc* bindingSetDesc, int slot, nvrhi::IBuffer* buffer)
    {
        bindingSetDesc->addItem(
            nvrhi::BindingSetItem::RawBuffer_SRV(static_cast<uint32_t>(slot), buffer));
    }

    // RWByteAddressBuffer at u<slot>; the buffer must allow raw views and UAVs.
    DONUT_API void Donut_BindRawBufferUAV(nvrhi::BindingSetDesc* bindingSetDesc, int slot, nvrhi::IBuffer* buffer)
    {
        bindingSetDesc->addItem(
            nvrhi::BindingSetItem::RawBuffer_UAV(static_cast<uint32_t>(slot), buffer));
    }

    // Element arrayElement of a Donut_LayoutTextureSRVArray array at t<slot>.
    DONUT_API void Donut_BindTextureSRVArrayElement(nvrhi::BindingSetDesc* bindingSetDesc, int slot, int arrayElement, nvrhi::ITexture* texture)
    {
        bindingSetDesc->addItem(
            nvrhi::BindingSetItem::Texture_SRV(static_cast<uint32_t>(slot), texture)
                .setArrayElement(static_cast<uint32_t>(arrayElement)));
    }

    // Element arrayElement of a Donut_LayoutConstantBufferArray, Donut_LayoutRawBufferSRVArray or
    // Donut_LayoutStructuredBufferSRVArray array at b / t<slot>.
    DONUT_API void Donut_BindConstantBufferArrayElement(nvrhi::BindingSetDesc* bindingSetDesc, int slot, int arrayElement, nvrhi::IBuffer* constantBuffer)
    {
        bindingSetDesc->addItem(
            nvrhi::BindingSetItem::ConstantBuffer(static_cast<uint32_t>(slot), constantBuffer)
                .setArrayElement(static_cast<uint32_t>(arrayElement)));
    }

    DONUT_API void Donut_BindRawBufferSRVArrayElement(nvrhi::BindingSetDesc* bindingSetDesc, int slot, int arrayElement, nvrhi::IBuffer* buffer)
    {
        bindingSetDesc->addItem(
            nvrhi::BindingSetItem::RawBuffer_SRV(static_cast<uint32_t>(slot), buffer)
                .setArrayElement(static_cast<uint32_t>(arrayElement)));
    }

    DONUT_API void Donut_BindStructuredBufferSRVArrayElement(nvrhi::BindingSetDesc* bindingSetDesc, int slot, int arrayElement, nvrhi::IBuffer* buffer)
    {
        bindingSetDesc->addItem(
            nvrhi::BindingSetItem::StructuredBuffer_SRV(static_cast<uint32_t>(slot), buffer)
                .setArrayElement(static_cast<uint32_t>(arrayElement)));
    }

    // The push constants of a Donut_LayoutPushConstants item: byteSize bytes at b<slot>, whose
    // values are given when dispatching or drawing (Donut_DispatchWithPushConstants,
    // Donut_DrawIndexedWithPushConstants).
    DONUT_API void Donut_BindPushConstants(nvrhi::BindingSetDesc* bindingSetDesc, int slot, int byteSize)
    {
        bindingSetDesc->addItem(
            nvrhi::BindingSetItem::PushConstants(static_cast<uint32_t>(slot), static_cast<uint32_t>(byteSize)));
    }

    // cbuffer at b<slot>: the whole of a constant buffer (required for volatile ones).
    DONUT_API void Donut_BindEntireConstantBuffer(nvrhi::BindingSetDesc* bindingSetDesc, int slot, nvrhi::IBuffer* constantBuffer)
    {
        bindingSetDesc->addItem(
            nvrhi::BindingSetItem::ConstantBuffer(static_cast<uint32_t>(slot), constantBuffer));
    }

    // Texture2D at t<slot>.
    DONUT_API void Donut_BindTextureSRV(nvrhi::BindingSetDesc* bindingSetDesc, int slot, nvrhi::ITexture* texture)
    {
        bindingSetDesc->addItem(
            nvrhi::BindingSetItem::Texture_SRV(static_cast<uint32_t>(slot), texture));
    }

    // Same, one level of the texture only (e.g. the level above the one a pass draws into).
    DONUT_API void Donut_BindTextureSRVMip(nvrhi::BindingSetDesc* bindingSetDesc, int slot, nvrhi::ITexture* texture, int mipLevel)
    {
        bindingSetDesc->addItem(nvrhi::BindingSetItem::Texture_SRV(
            static_cast<uint32_t>(slot), texture, nvrhi::Format::UNKNOWN,
            nvrhi::TextureSubresourceSet(uint32_t(mipLevel), 1, 0, 1)));
    }

    // Same, mipCount levels from firstMip on (the shader's level 0 is firstMip).
    DONUT_API void Donut_BindTextureSRVMips(nvrhi::BindingSetDesc* bindingSetDesc, int slot, nvrhi::ITexture* texture, int firstMip, int mipCount)
    {
        bindingSetDesc->addItem(nvrhi::BindingSetItem::Texture_SRV(
            static_cast<uint32_t>(slot), texture, nvrhi::Format::UNKNOWN,
            nvrhi::TextureSubresourceSet(uint32_t(firstMip), uint32_t(mipCount), 0, 1)));
    }

    // SamplerState at s<slot>.
    DONUT_API void Donut_BindSampler(nvrhi::BindingSetDesc* bindingSetDesc, int slot, nvrhi::ISampler* sampler)
    {
        bindingSetDesc->addItem(
            nvrhi::BindingSetItem::Sampler(static_cast<uint32_t>(slot), sampler));
    }

    // The layout a binding set was created with; valid as long as the binding set. Use it for
    // more binding sets (Donut_CreateBindingSetForLayout) and pipelines.
    DONUT_API nvrhi::IBindingLayout* Donut_GetBindingLayout(nvrhi::IBindingSet* bindingSet)
    {
        return bindingSet->getLayout();
    }

    // Triangle list, no depth test, for the frame's framebuffer layout, with an input layout
    // and one binding layout. Returns null on failure.
    DONUT_API nvrhi::IGraphicsPipeline* Donut_CreateGraphicsPipelineWithLayouts(App* app, FrameContext* frame, nvrhi::IShader* vertexShader, nvrhi::IShader* pixelShader,
        nvrhi::IInputLayout* inputLayout, nvrhi::IBindingLayout* bindingLayout)
    {
        nvrhi::GraphicsPipelineDesc desc;
        desc.VS = vertexShader;
        desc.PS = pixelShader;
        desc.inputLayout = inputLayout;
        desc.bindingLayouts = { bindingLayout };
        desc.primType = nvrhi::PrimitiveType::TriangleList;
        desc.renderState.depthStencilState.depthTestEnable = false;

        App* a = app;
        return a->Own(a->device()->createGraphicsPipeline(desc, frame->framebuffer->getFramebufferInfo()));
    }

    // Pipeline without depth test for the frame's framebuffer layout, drawing primitiveType (an
    // nvrhi::PrimitiveType value), with an optional input layout and an optional binding layout
    // (null for either means none). Returns null on failure.
    DONUT_API nvrhi::IGraphicsPipeline* Donut_CreateGraphicsPipelineWithTopology(App* app, FrameContext* frame, nvrhi::IShader* vertexShader, nvrhi::IShader* pixelShader,
        nvrhi::IInputLayout* inputLayout, nvrhi::IBindingLayout* bindingLayout, int primitiveType)
    {
        nvrhi::GraphicsPipelineDesc desc;
        desc.VS = vertexShader;
        desc.PS = pixelShader;
        desc.inputLayout = inputLayout;
        if (bindingLayout)
            desc.bindingLayouts = { bindingLayout };
        desc.primType = static_cast<nvrhi::PrimitiveType>(primitiveType);
        desc.renderState.depthStencilState.depthTestEnable = false;

        App* a = app;
        return a->Own(a->device()->createGraphicsPipeline(desc, frame->framebuffer->getFramebufferInfo()));
    }

    // blendMode, a BlendMode value: 1 is additive (color One + One, alpha SrcAlpha + DstAlpha), 2
    // alpha blending (color SrcAlpha + InvSrcAlpha, alpha InvSrcAlpha + Zero), 3 alpha blending
    // "over" (color SrcAlpha + InvSrcAlpha, alpha One + InvSrcAlpha), 4 premultiplied alpha
    // (color and alpha One + InvSrcAlpha), 0 none.
    static void SetBlendMode(nvrhi::BlendState::RenderTarget& target, int blendMode)
    {
        if (blendMode == 4)
        {
            target
                .enableBlend()
                .setSrcBlend(nvrhi::BlendFactor::One)
                .setDestBlend(nvrhi::BlendFactor::InvSrcAlpha)
                .setBlendOp(nvrhi::BlendOp::Add)
                .setSrcBlendAlpha(nvrhi::BlendFactor::One)
                .setDestBlendAlpha(nvrhi::BlendFactor::InvSrcAlpha)
                .setBlendOpAlpha(nvrhi::BlendOp::Add);
            return;
        }
        if (blendMode == 1)
        {
            target
                .enableBlend()
                .setSrcBlend(nvrhi::BlendFactor::One)
                .setDestBlend(nvrhi::BlendFactor::One)
                .setBlendOp(nvrhi::BlendOp::Add)
                .setSrcBlendAlpha(nvrhi::BlendFactor::SrcAlpha)
                .setDestBlendAlpha(nvrhi::BlendFactor::DstAlpha)
                .setBlendOpAlpha(nvrhi::BlendOp::Add);
        }
        else if (blendMode == 3)
        {
            target
                .enableBlend()
                .setSrcBlend(nvrhi::BlendFactor::SrcAlpha)
                .setDestBlend(nvrhi::BlendFactor::InvSrcAlpha)
                .setBlendOp(nvrhi::BlendOp::Add)
                .setSrcBlendAlpha(nvrhi::BlendFactor::One)
                .setDestBlendAlpha(nvrhi::BlendFactor::InvSrcAlpha)
                .setBlendOpAlpha(nvrhi::BlendOp::Add);
        }
        else if (blendMode == 2)
        {
            target
                .enableBlend()
                .setSrcBlend(nvrhi::BlendFactor::SrcAlpha)
                .setDestBlend(nvrhi::BlendFactor::InvSrcAlpha)
                .setBlendOp(nvrhi::BlendOp::Add)
                .setSrcBlendAlpha(nvrhi::BlendFactor::InvSrcAlpha)
                .setDestBlendAlpha(nvrhi::BlendFactor::Zero)
                .setBlendOpAlpha(nvrhi::BlendOp::Add);
        }
        else
        {
            target.disableBlend();
        }
    }

    // Same, blending into the framebuffer with blendMode (a BlendMode value, see SetBlendMode).
    // Returns null on failure.
    DONUT_API nvrhi::IGraphicsPipeline* Donut_CreateGraphicsPipelineWithBlend(App* app, FrameContext* frame, nvrhi::IShader* vertexShader, nvrhi::IShader* pixelShader,
        nvrhi::IInputLayout* inputLayout, nvrhi::IBindingLayout* bindingLayout, int primitiveType, int blendMode)
    {
        nvrhi::GraphicsPipelineDesc desc;
        desc.VS = vertexShader;
        desc.PS = pixelShader;
        desc.inputLayout = inputLayout;
        if (bindingLayout)
            desc.bindingLayouts = { bindingLayout };
        desc.primType = static_cast<nvrhi::PrimitiveType>(primitiveType);
        desc.renderState.depthStencilState.depthTestEnable = false;
        SetBlendMode(desc.renderState.blendState.targets[0], blendMode);

        App* a = app;
        return a->Own(a->device()->createGraphicsPipeline(desc, frame->framebuffer->getFramebufferInfo()));
    }

    // RGBA8_UNORM texture of width x height that compute shaders write as RWTexture2D<float4> and
    // pixel shaders read; NVRHI tracks its state, which rests at NonPixelShaderResource. Returns
    // null on failure.
    DONUT_API nvrhi::ITexture* Donut_CreateUAVTexture(App* app, int width, int height, const char* debugName)
    {
        auto desc = nvrhi::TextureDesc()
            .setFormat(nvrhi::Format::RGBA8_UNORM)
            .setWidth(static_cast<uint32_t>(width))
            .setHeight(static_cast<uint32_t>(height))
            .setIsUAV(true)
            .setDebugName(debugName)
            .enableAutomaticStateTracking(nvrhi::ResourceStates::NonPixelShaderResource);

        App* a = app;
        return a->Own(a->device()->createTexture(desc));
    }

    // Render target (for Donut_CreateFramebuffer) of width x height in `format` (an nvrhi::Format
    // value) that shaders can also read; resting at ShaderResource. A depth format makes a depth
    // buffer, cleared to 1 by default, whose shader view reads the depth. Returns null on failure.
    DONUT_API nvrhi::ITexture* Donut_CreateRenderTargetTexture(App* app, int width, int height, int format, const char* debugName);

    // Same, typeless: framebuffers can see it in other formats of its family
    // (Donut_CreateFramebufferWithColorFormat), e.g. an SRGBA8_UNORM texture as RGBA8_UNORM (stored
    // without sRGB encoding) or RGBA8_UINT (for logic operations, which D3D12 has on UINT targets
    // only); shaders read it in `format`.
    DONUT_API nvrhi::ITexture* Donut_CreateTypelessRenderTargetTexture(App* app, int width, int height, int format, const char* debugName)
    {
        auto desc = nvrhi::TextureDesc()
            .setFormat(static_cast<nvrhi::Format>(format))
            .setWidth(static_cast<uint32_t>(width))
            .setHeight(static_cast<uint32_t>(height))
            .setIsRenderTarget(true)
            .setIsTypeless(true)
            .setDebugName(debugName)
            .setInitialState(nvrhi::ResourceStates::ShaderResource)
            .setKeepInitialState(true);

        App* a = app;
        return a->Own(a->device()->createTexture(desc));
    }

    // Render target of width x height with mipLevels levels (draw into one with
    // Donut_CreateFramebufferForMip, read another with Donut_BindTextureSRVMip) in `format`, that
    // shaders read with all its levels; typeless, so that copies from textures of other formats of
    // its family land (e.g. RGBA8_UNORM data into SRGBA8_UNORM). Resting at ShaderResource. Returns
    // null on failure.
    DONUT_API nvrhi::ITexture* Donut_CreateMipmappedRenderTarget(App* app, int width, int height, int mipLevels, int format,
        const char* debugName)
    {
        auto desc = nvrhi::TextureDesc()
            .setFormat(static_cast<nvrhi::Format>(format))
            .setWidth(static_cast<uint32_t>(width))
            .setHeight(static_cast<uint32_t>(height))
            .setMipLevels(static_cast<uint32_t>(mipLevels))
            .setIsRenderTarget(true)
            .setIsTypeless(true)
            .setDebugName(debugName)
            .setInitialState(nvrhi::ResourceStates::ShaderResource)
            .setKeepInitialState(true);

        App* a = app;
        return a->Own(a->device()->createTexture(desc));
    }

    // Texture of width x height with mipLevels levels in `format` (block-compressed formats too) for
    // shaders to read, its levels written with Donut_WriteTextureLevel; resting at ShaderResource.
    // Returns null on failure.
    DONUT_API nvrhi::ITexture* Donut_CreateTextureWithLevels(App* app, int width, int height, int mipLevels, int format, const char* debugName)
    {
        auto desc = nvrhi::TextureDesc()
            .setFormat(static_cast<nvrhi::Format>(format))
            .setWidth(static_cast<uint32_t>(width))
            .setHeight(static_cast<uint32_t>(height))
            .setMipLevels(static_cast<uint32_t>(mipLevels))
            .setDebugName(debugName)
            .setInitialState(nvrhi::ResourceStates::ShaderResource)
            .setKeepInitialState(true);

        App* a = app;
        return a->Own(a->device()->createTexture(desc));
    }

    // Uploads a level of a texture from data, its rows (of 4 x 4 blocks for block-compressed
    // formats) rowPitch bytes apart, copied during the call, recorded into an open command list.
    DONUT_API void Donut_WriteTextureLevel(nvrhi::ICommandList* commandList, nvrhi::ITexture* texture, int mipLevel, const void* data, int rowPitch)
    {
        commandList->writeTexture(texture, 0, static_cast<uint32_t>(mipLevel),
            data, static_cast<size_t>(rowPitch));
    }

    // Volume texture of width x height x depth in `format` (one level) for shaders to read
    // (Texture3D<...>), written with Donut_WriteVolumeTexture or, if unorderedAccess, by compute shaders
    // too (RWTexture3D<...>); resting at ShaderResource.
    DONUT_API nvrhi::ITexture* Donut_CreateVolumeTexture(App* app, int width, int height, int depth, int format, bool unorderedAccess,
        const char* debugName)
    {
        auto desc = nvrhi::TextureDesc()
            .setDimension(nvrhi::TextureDimension::Texture3D)
            .setFormat(static_cast<nvrhi::Format>(format))
            .setWidth(static_cast<uint32_t>(width))
            .setHeight(static_cast<uint32_t>(height))
            .setDepth(static_cast<uint32_t>(depth))
            .setIsUAV(unorderedAccess)
            .setDebugName(debugName)
            .setInitialState(nvrhi::ResourceStates::ShaderResource)
            .setKeepInitialState(true);

        App* a = app;
        return a->Own(a->device()->createTexture(desc));
    }

    // Texture of width x height with mipLevels levels in `format` that compute shaders write
    // (RWTexture2D<...>) and Donut_CreateMipMapGenPass fills down; resting at ShaderResource.
    DONUT_API nvrhi::ITexture* Donut_CreateMipmappedUAVTexture(App* app, int width, int height, int mipLevels, int format,
        const char* debugName)
    {
        auto desc = nvrhi::TextureDesc()
            .setFormat(static_cast<nvrhi::Format>(format))
            .setWidth(static_cast<uint32_t>(width))
            .setHeight(static_cast<uint32_t>(height))
            .setMipLevels(static_cast<uint32_t>(mipLevels))
            .setIsUAV(true)
            .setDebugName(debugName)
            .setInitialState(nvrhi::ResourceStates::ShaderResource)
            .setKeepInitialState(true);

        App* a = app;
        return a->Own(a->device()->createTexture(desc));
    }

    // Uploads a volume texture from data: rows rowPitch bytes apart, slices depthPitch bytes apart,
    // copied during the call, recorded into an open command list.
    DONUT_API void Donut_WriteVolumeTexture(nvrhi::ICommandList* commandList, nvrhi::ITexture* texture, const void* data, int rowPitch,
        int depthPitch)
    {
        commandList->writeTexture(texture, 0, 0, data, static_cast<size_t>(rowPitch), static_cast<size_t>(depthPitch));
    }

    // Render target of width x height in `format` that shaders also read and write as a UAV
    // (RWTexture2D<...>), e.g. one pass's output another's compute shaders read; resting at
    // UnorderedAccess. Returns null on failure.
    DONUT_API nvrhi::ITexture* Donut_CreateRenderTargetUAVTexture(App* app, int width, int height, int format, const char* debugName)
    {
        auto desc = nvrhi::TextureDesc()
            .setFormat(static_cast<nvrhi::Format>(format))
            .setWidth(static_cast<uint32_t>(width))
            .setHeight(static_cast<uint32_t>(height))
            .setIsRenderTarget(true)
            .setIsUAV(true)
            .setDebugName(debugName)
            .setInitialState(nvrhi::ResourceStates::UnorderedAccess)
            .setKeepInitialState(true);

        App* a = app;
        return a->Own(a->device()->createTexture(desc));
    }

    DONUT_API nvrhi::ITexture* Donut_CreateRenderTargetTexture(App* app, int width, int height, int format, const char* debugName)
    {
        const auto textureFormat = static_cast<nvrhi::Format>(format);
        auto desc = nvrhi::TextureDesc()
            .setFormat(textureFormat)
            .setWidth(static_cast<uint32_t>(width))
            .setHeight(static_cast<uint32_t>(height))
            .setIsRenderTarget(true)
            .setDebugName(debugName)
            .setInitialState(nvrhi::ResourceStates::ShaderResource)
            .setKeepInitialState(true);
        if (nvrhi::getFormatInfo(textureFormat).hasDepth)
        {
            // Typeless, for the depth-stencil view and the shader resource view to differ in format.
            desc.setIsTypeless(true).setClearValue(nvrhi::Color(1.f));
        }

        App* a = app;
        return a->Own(a->device()->createTexture(desc));
    }

    // Depth buffer of width x height in `format` (a depth nvrhi::Format value), optimized for
    // clears to clearDepth (e.g. 0 for reversed depth), that shaders can also read (resting at
    // ShaderResource). Returns null on failure.
    DONUT_API nvrhi::ITexture* Donut_CreateDepthTexture(App* app, int width, int height, int format, double clearDepth, const char* debugName)
    {
        auto desc = nvrhi::TextureDesc()
            .setFormat(static_cast<nvrhi::Format>(format))
            .setWidth(static_cast<uint32_t>(width))
            .setHeight(static_cast<uint32_t>(height))
            .setIsRenderTarget(true)
            .setIsTypeless(true)
            .setClearValue(nvrhi::Color(float(clearDepth)))
            .setDebugName(debugName)
            .setInitialState(nvrhi::ResourceStates::ShaderResource)
            .setKeepInitialState(true);

        App* a = app;
        return a->Own(a->device()->createTexture(desc));
    }

    // Texture of width x height in `format` (an nvrhi::Format value) that shaders write and read as
    // a UAV (RWTexture2D<...>), resting at UnorderedAccess; clear it with Donut_ClearTextureUInt or
    // Donut_ClearTextureFloat. Returns null on failure.
    DONUT_API nvrhi::ITexture* Donut_CreateUAVTextureWithFormat(App* app, int width, int height, int format, const char* debugName)
    {
        auto desc = nvrhi::TextureDesc()
            .setFormat(static_cast<nvrhi::Format>(format))
            .setWidth(static_cast<uint32_t>(width))
            .setHeight(static_cast<uint32_t>(height))
            .setIsUAV(true)
            .setDebugName(debugName)
            .setInitialState(nvrhi::ResourceStates::UnorderedAccess)
            .setKeepInitialState(true);

        App* a = app;
        return a->Own(a->device()->createTexture(desc));
    }

    // Same, an array of arraySize slices (RWTexture2DArray<...>; Texture2DArray when read).
    DONUT_API nvrhi::ITexture* Donut_CreateUAVTextureArray(App* app, int width, int height, int arraySize, int format, const char* debugName)
    {
        auto desc = nvrhi::TextureDesc()
            .setDimension(nvrhi::TextureDimension::Texture2DArray)
            .setFormat(static_cast<nvrhi::Format>(format))
            .setWidth(static_cast<uint32_t>(width))
            .setHeight(static_cast<uint32_t>(height))
            .setArraySize(static_cast<uint32_t>(arraySize))
            .setIsUAV(true)
            .setDebugName(debugName)
            .setInitialState(nvrhi::ResourceStates::UnorderedAccess)
            .setKeepInitialState(true);

        App* a = app;
        return a->Own(a->device()->createTexture(desc));
    }

    // Textures for compute shaders on the compute queue (as well as the graphics queue): they rest
    // at NonPixelShaderResource between command lists, as D3D12 compute queues can't make or undo
    // transitions to pixel shader states.

    // Render target of width x height in `format` (an nvrhi::Format value) that shaders read.
    // Returns null on failure.
    DONUT_API nvrhi::ITexture* Donut_CreateComputeReadableRenderTarget(App* app, int width, int height, int format, const char* debugName)
    {
        auto desc = nvrhi::TextureDesc()
            .setFormat(static_cast<nvrhi::Format>(format))
            .setWidth(static_cast<uint32_t>(width))
            .setHeight(static_cast<uint32_t>(height))
            .setIsRenderTarget(true)
            .setDebugName(debugName)
            .setInitialState(nvrhi::ResourceStates::NonPixelShaderResource)
            .setKeepInitialState(true);

        App* a = app;
        return a->Own(a->device()->createTexture(desc));
    }

    // Texture of width x height in `format` that compute shaders write (RWTexture2D<float4>) and
    // shaders read. Returns null on failure.
    DONUT_API nvrhi::ITexture* Donut_CreateComputeTexture(App* app, int width, int height, int format, const char* debugName)
    {
        auto desc = nvrhi::TextureDesc()
            .setFormat(static_cast<nvrhi::Format>(format))
            .setWidth(static_cast<uint32_t>(width))
            .setHeight(static_cast<uint32_t>(height))
            .setIsUAV(true)
            .setDebugName(debugName)
            .setInitialState(nvrhi::ResourceStates::NonPixelShaderResource)
            .setKeepInitialState(true);

        App* a = app;
        return a->Own(a->device()->createTexture(desc));
    }

    // Framebuffer of one color target and an optional depth target (null for none), textures from
    // Donut_CreateRenderTargetTexture. Draw into it with Donut_BeginDrawToFramebuffer. Returns null
    // on failure.
    DONUT_API nvrhi::IFramebuffer* Donut_CreateFramebuffer(App* app, nvrhi::ITexture* colorTexture, nvrhi::ITexture* depthTexture)
    {
        auto desc = nvrhi::FramebufferDesc().addColorAttachment(colorTexture);
        if (depthTexture)
            desc.setDepthAttachment(depthTexture);

        App* a = app;
        return a->Own(a->device()->createFramebuffer(desc));
    }

    // Same, the color target seen in colorFormat (an nvrhi::Format value of the texture's family:
    // e.g. RGBA8_UINT or RGBA8_UNORM for a typeless SRGBA8_UNORM texture,
    // Donut_CreateTypelessRenderTargetTexture).
    DONUT_API nvrhi::IFramebuffer* Donut_CreateFramebufferWithColorFormat(App* app, nvrhi::ITexture* colorTexture, int colorFormat, nvrhi::ITexture* depthTexture)
    {
        auto desc = nvrhi::FramebufferDesc().addColorAttachment(nvrhi::FramebufferAttachment()
            .setTexture(colorTexture)
            .setFormat(static_cast<nvrhi::Format>(colorFormat)));
        if (depthTexture)
            desc.setDepthAttachment(depthTexture);

        App* a = app;
        return a->Own(a->device()->createFramebuffer(desc));
    }

    // Framebuffer of a depth target alone (e.g. a shadow map). Returns null on failure.
    DONUT_API nvrhi::IFramebuffer* Donut_CreateDepthFramebuffer(App* app, nvrhi::ITexture* depthTexture)
    {
        auto desc = nvrhi::FramebufferDesc().setDepthAttachment(depthTexture);

        App* a = app;
        return a->Own(a->device()->createFramebuffer(desc));
    }

    // Same, with two color targets (SV_Target0 and SV_Target1).
    DONUT_API nvrhi::IFramebuffer* Donut_CreateFramebufferWithTwoTargets(App* app, nvrhi::ITexture* colorTexture0, nvrhi::ITexture* colorTexture1, nvrhi::ITexture* depthTexture)
    {
        auto desc = nvrhi::FramebufferDesc()
            .addColorAttachment(colorTexture0)
            .addColorAttachment(colorTexture1);
        if (depthTexture)
            desc.setDepthAttachment(depthTexture);

        App* a = app;
        return a->Own(a->device()->createFramebuffer(desc));
    }

    // Same, with three color targets (SV_Target0 to SV_Target2).
    DONUT_API nvrhi::IFramebuffer* Donut_CreateFramebufferWithThreeTargets(App* app, nvrhi::ITexture* colorTexture0, nvrhi::ITexture* colorTexture1, nvrhi::ITexture* colorTexture2,
        nvrhi::ITexture* depthTexture)
    {
        auto desc = nvrhi::FramebufferDesc()
            .addColorAttachment(colorTexture0)
            .addColorAttachment(colorTexture1)
            .addColorAttachment(colorTexture2);
        if (depthTexture)
            desc.setDepthAttachment(depthTexture);

        App* a = app;
        return a->Own(a->device()->createFramebuffer(desc));
    }

    // Framebuffer of seven color targets (the first seven SV_Target outputs) and an optional depth target.
    DONUT_API nvrhi::IFramebuffer* Donut_CreateFramebufferWithSevenTargets(App* app, nvrhi::ITexture* colorTexture0, nvrhi::ITexture* colorTexture1,
        nvrhi::ITexture* colorTexture2, nvrhi::ITexture* colorTexture3, nvrhi::ITexture* colorTexture4, nvrhi::ITexture* colorTexture5,
        nvrhi::ITexture* colorTexture6, nvrhi::ITexture* depthTexture)
    {
        auto desc = nvrhi::FramebufferDesc()
            .addColorAttachment(colorTexture0)
            .addColorAttachment(colorTexture1)
            .addColorAttachment(colorTexture2)
            .addColorAttachment(colorTexture3)
            .addColorAttachment(colorTexture4)
            .addColorAttachment(colorTexture5)
            .addColorAttachment(colorTexture6);
        if (depthTexture)
            desc.setDepthAttachment(depthTexture);

        App* a = app;
        return a->Own(a->device()->createFramebuffer(desc));
    }

    // Framebuffer of one level of a color target (e.g. of Donut_CreateTiledTexture), to draw into
    // while sampling another level (Donut_BindTextureSRVMip). Returns null on failure.
    DONUT_API nvrhi::IFramebuffer* Donut_CreateFramebufferForMip(App* app, nvrhi::ITexture* colorTexture, int mipLevel)
    {
        auto desc = nvrhi::FramebufferDesc().addColorAttachment(nvrhi::FramebufferAttachment()
            .setTexture(colorTexture)
            .setSubresources(nvrhi::TextureSubresourceSet(uint32_t(mipLevel), 1, 0, 1)));

        App* a = app;
        return a->Own(a->device()->createFramebuffer(desc));
    }

    // --- Tiled textures ----------------------------------------------------------------------

    // A 2D texture of width x height and mipLevels levels in `format` whose memory is mapped tile by
    // tile (Donut_ApplyTileMappings), from heaps of Donut_CreateTileHeap: unmapped tiles read as
    // zeros, and shaders can tell (CheckAccessFullyMapped). It rests as a shader resource, and is a
    // copy source and destination and a render target (e.g. to fill a level from the one above it).
    // Requires Donut_HasSparseResidency. Returns null on failure.
    DONUT_API nvrhi::ITexture* Donut_CreateTiledTexture(App* app, int width, int height, int mipLevels, int format, const char* debugName)
    {
        nvrhi::TextureDesc desc;
        desc.width = static_cast<uint32_t>(width);
        desc.height = static_cast<uint32_t>(height);
        desc.mipLevels = static_cast<uint32_t>(mipLevels);
        desc.format = static_cast<nvrhi::Format>(format);
        desc.dimension = nvrhi::TextureDimension::Texture2D;
        desc.isTiled = true;
        desc.isRenderTarget = true;
        desc.initialState = nvrhi::ResourceStates::ShaderResource;
        desc.keepInitialState = true;
        desc.debugName = debugName;

        App* a = app;
        return a->Own(a->device()->createTexture(desc));
    }

    // A tiled texture's tiling, into dst (Ref of a `let` int array of 4): the tile's width and
    // height in texels, the number of levels made of whole tiles, and the number of levels packed
    // into the mip tail after them.
    DONUT_API void Donut_GetTextureTiling(App* app, nvrhi::ITexture* texture, int* dst)
    {
        uint32_t numTiles = 0;
        nvrhi::PackedMipDesc packedMips;
        nvrhi::TileShape tileShape;
        uint32_t subresourceTilingsNum = 0;
        app->device()->getTextureTiling(texture, &numTiles, &packedMips, &tileShape,
            &subresourceTilingsNum, nullptr);
        dst[0] = static_cast<int>(tileShape.widthInTexels);
        dst[1] = static_cast<int>(tileShape.heightInTexels);
        dst[2] = static_cast<int>(packedMips.numStandardMips);
        dst[3] = static_cast<int>(packedMips.numPackedMips);
    }

    // The number of tiles a tiled texture's packed levels (its mip tail) take together: 0 if it has
    // none.
    DONUT_API int Donut_GetTexturePackedMipTileCount(App* app, nvrhi::ITexture* texture)
    {
        uint32_t numTiles = 0;
        nvrhi::PackedMipDesc packedMips;
        nvrhi::TileShape tileShape;
        uint32_t subresourceTilingsNum = 0;
        app->device()->getTextureTiling(texture, &numTiles, &packedMips, &tileShape,
            &subresourceTilingsNum, nullptr);
        return packedMips.numPackedMips > 0 ? static_cast<int>(packedMips.numTilesForPackedMips) : 0;
    }

    // Device memory to map tiles of tiled textures into: byteSize bytes, a multiple of the 64 KiB
    // tile. Release it (Donut_ReleaseResource) once no tile is mapped to it any more and the GPU is
    // done with what used it. Returns null on failure.
    DONUT_API nvrhi::IHeap* Donut_CreateTileHeap(App* app, double byteSize, const char* debugName)
    {
        nvrhi::HeapDesc desc;
        desc.capacity = static_cast<uint64_t>(byteSize);
        desc.type = nvrhi::HeapType::DeviceLocal;
        desc.debugName = debugName;

        App* a = app;
        return a->Own(a->device()->createHeap(desc));
    }

    // A heap that textures are placed in (Donut_CreatePlacedTexture): D3D12's own ID3D12Heap (NVRHI
    // creates its heaps for MSAA alignment and places textures at the default 64 KB one), NVRHI's
    // heap on Vulkan.
    struct TextureHeap
    {
        nvrhi::GraphicsAPI api = nvrhi::GraphicsAPI::D3D12;
        uint64_t capacity = 0;
#if DONUT_WITH_DX12
        Microsoft::WRL::ComPtr<ID3D12Heap> d3dHeap;
#endif
        nvrhi::HeapHandle heap;
    };

    // (Filled in place: a function in the extern "C" block can't return a C++ type.)
    static void PlacedTextureDesc(nvrhi::TextureDesc& desc, int width, int height, int format, const char* debugName)
    {
        desc = nvrhi::TextureDesc()
            .setWidth(uint32_t(width))
            .setHeight(uint32_t(height))
            .setFormat(static_cast<nvrhi::Format>(format))
            .setDebugName(debugName)
            .setInitialState(nvrhi::ResourceStates::ShaderResource)
            .setKeepInitialState(true);
    }

#if DONUT_WITH_DX12
    // The D3D12 resource desc of a placed texture, and its allocation: small textures (whose most
    // detailed level fits in 64 KB) at the 4 KB small resource alignment when the device grants it.
    static D3D12_RESOURCE_DESC PlacedTextureD3D12Desc(ID3D12Device* device, int width, int height, int format,
        D3D12_RESOURCE_ALLOCATION_INFO& info)
    {
        D3D12_RESOURCE_DESC desc = {};
        desc.Dimension = D3D12_RESOURCE_DIMENSION_TEXTURE2D;
        desc.Alignment = D3D12_SMALL_RESOURCE_PLACEMENT_ALIGNMENT;
        desc.Width = UINT64(width);
        desc.Height = UINT(height);
        desc.DepthOrArraySize = 1;
        desc.MipLevels = 1;
        desc.Format = nvrhi::d3d12::convertFormat(static_cast<nvrhi::Format>(format));
        desc.SampleDesc.Count = 1;
        info = device->GetResourceAllocationInfo(0, 1, &desc);
        if (info.Alignment != D3D12_SMALL_RESOURCE_PLACEMENT_ALIGNMENT)
        {
            // Not granted: the alignment D3D12 picks.
            desc.Alignment = 0;
            info = device->GetResourceAllocationInfo(0, 1, &desc);
        }
        return desc;
    }
#endif

    // The bytes a width x height, one level texture of `format` takes in a texture heap
    // (Donut_CreatePlacedTexture), its alignment included: D3D12's small resource alignment (4 KB)
    // where it's granted, Vulkan's memory requirements.
    DONUT_API double Donut_GetPlacedTextureSize(App* app, int width, int height, int format)
    {
        App* a = app;
        nvrhi::IDevice* device = a->device();
#if DONUT_WITH_DX12
        if (device->getGraphicsAPI() == nvrhi::GraphicsAPI::D3D12)
        {
            D3D12_RESOURCE_ALLOCATION_INFO info;
            PlacedTextureD3D12Desc(device->getNativeObject(nvrhi::ObjectTypes::D3D12_Device), width, height, format, info);
            return double(info.SizeInBytes);
        }
#endif
        nvrhi::TextureDesc desc;
        PlacedTextureDesc(desc, width, height, format, "PlacedTextureSize");
        desc.isVirtual = true;
        nvrhi::TextureHandle texture = device->createTexture(desc);
        if (!texture)
            return 0.0;
        const nvrhi::MemoryRequirements requirements = device->getTextureMemoryRequirements(texture);
        const uint64_t alignment = requirements.alignment ? requirements.alignment : 1;
        return double((requirements.size + alignment - 1) / alignment * alignment);
    }

    // A heap of byteSize bytes of device memory for textures (Donut_CreatePlacedTexture); null on
    // failure. D3D11 has none.
    DONUT_API TextureHeap* Donut_CreateTextureHeap(App* app, double byteSize, const char* debugName)
    {
        App* a = app;
        nvrhi::IDevice* device = a->device();
        auto heap = std::make_shared<TextureHeap>();
        heap->api = device->getGraphicsAPI();
        heap->capacity = uint64_t(byteSize);
#if DONUT_WITH_DX12
        if (heap->api == nvrhi::GraphicsAPI::D3D12)
        {
            ID3D12Device* d3dDevice = device->getNativeObject(nvrhi::ObjectTypes::D3D12_Device);
            D3D12_HEAP_DESC heapDesc = {};
            heapDesc.SizeInBytes = heap->capacity;
            heapDesc.Properties.Type = D3D12_HEAP_TYPE_DEFAULT;
            heapDesc.Alignment = D3D12_DEFAULT_RESOURCE_PLACEMENT_ALIGNMENT;
            heapDesc.Flags = D3D12_HEAP_FLAG_DENY_BUFFERS | D3D12_HEAP_FLAG_DENY_RT_DS_TEXTURES;
            if (FAILED(d3dDevice->CreateHeap(&heapDesc, IID_PPV_ARGS(&heap->d3dHeap))))
                return nullptr;
            if (debugName)
                heap->d3dHeap->SetName(Widen(debugName).c_str());
            return a->OwnObject(heap);
        }
#endif
        if (heap->api != nvrhi::GraphicsAPI::VULKAN)
            return nullptr;
        nvrhi::HeapDesc desc;
        desc.capacity = heap->capacity;
        desc.type = nvrhi::HeapType::DeviceLocal;
        desc.debugName = debugName;
        heap->heap = device->createHeap(desc);
        if (!heap->heap)
            return nullptr;
        return a->OwnObject(heap);
    }

    // A width x height, one level texture of `format` that shaders read, placed in a texture heap
    // at byteOffset (a multiple of Donut_GetPlacedTextureSize's size); its first use recorded into an
    // open command list (D3D12's aliasing barrier). Fill it with Donut_WriteTextureLevel. Null on
    // failure.
    DONUT_API nvrhi::ITexture* Donut_CreatePlacedTexture(App* app, nvrhi::ICommandList* commandList, TextureHeap* textureHeap, double byteOffset, int width, int height,
        int format, const char* debugName)
    {
        App* a = app;
        nvrhi::IDevice* device = a->device();
        auto* heap = textureHeap;
        nvrhi::TextureDesc desc;
        PlacedTextureDesc(desc, width, height, format, debugName);
#if DONUT_WITH_DX12
        if (heap->api == nvrhi::GraphicsAPI::D3D12)
        {
            ID3D12Device* d3dDevice = device->getNativeObject(nvrhi::ObjectTypes::D3D12_Device);
            D3D12_RESOURCE_ALLOCATION_INFO info;
            const D3D12_RESOURCE_DESC resourceDesc = PlacedTextureD3D12Desc(d3dDevice, width, height, format, info);
            if (uint64_t(byteOffset) + info.SizeInBytes > heap->capacity)
                return nullptr;
            Microsoft::WRL::ComPtr<ID3D12Resource> resource;
            if (FAILED(d3dDevice->CreatePlacedResource(heap->d3dHeap.Get(), uint64_t(byteOffset), &resourceDesc,
                    D3D12_RESOURCE_STATE_ALL_SHADER_RESOURCE, nullptr, IID_PPV_ARGS(&resource))))
                return nullptr;
            if (debugName)
                resource->SetName(Widen(debugName).c_str());
            // The heap lives as long as the textures in it (as NVRHI's Vulkan textures keep theirs).
            static const GUID heapReference = { 0x6c1f3a52, 0x8d2e, 0x4b7a, { 0x9e, 0x31, 0x5f, 0x0c, 0x7d, 0x42, 0xa8, 0x19 } };
            resource->SetPrivateDataInterface(heapReference, heap->d3dHeap.Get());
            // The resource takes over its memory in the heap.
            ID3D12GraphicsCommandList* d3dCommandList = commandList->getNativeObject(
                nvrhi::ObjectTypes::D3D12_GraphicsCommandList);
            D3D12_RESOURCE_BARRIER barrier = {};
            barrier.Type = D3D12_RESOURCE_BARRIER_TYPE_ALIASING;
            barrier.Aliasing.pResourceAfter = resource.Get();
            d3dCommandList->ResourceBarrier(1, &barrier);
            return a->Own(device->createHandleForNativeTexture(nvrhi::ObjectTypes::D3D12_Resource,
                nvrhi::Object(resource.Get()), desc));
        }
#endif
        nvrhi::TextureDesc virtualDesc = desc;
        virtualDesc.isVirtual = true;
        nvrhi::TextureHandle texture = device->createTexture(virtualDesc);
        if (!texture || !heap->heap || !device->bindTextureMemory(texture, heap->heap, uint64_t(byteOffset)))
            return nullptr;
        return a->Own(texture);
    }

    // Tile mappings to apply in one go (Donut_ApplyTileMappings).
    struct TileMappings
    {
        struct Tile
        {
            nvrhi::IHeap* heap;
            nvrhi::TiledTextureCoordinate coordinate;
            uint64_t byteOffset;
            // Non-zero for the packed levels: their tile count, mapped as one range.
            uint32_t packedTileCount = 0;
        };
        std::vector<Tile> tiles;
    };

    DONUT_API TileMappings* Donut_CreateTileMappings()
    {
        return new TileMappings();
    }

    // Maps the tile at column x, row y of level mipLevel to byteOffset (a multiple of 64 KiB) in a
    // heap, or unmaps it (heap null).
    DONUT_API void Donut_TileMappingsAdd(TileMappings* tileMappings, int mipLevel, int x, int y, nvrhi::IHeap* heap, double byteOffset)
    {
        TileMappings::Tile tile;
        tile.heap = heap;
        tile.coordinate.mipLevel = static_cast<uint16_t>(mipLevel);
        tile.coordinate.x = static_cast<uint32_t>(x);
        tile.coordinate.y = static_cast<uint32_t>(y);
        tile.byteOffset = static_cast<uint64_t>(byteOffset);
        tileMappings->tiles.push_back(tile);
    }

    // Maps all the packed levels (the mip tail, from level firstPackedMip on) to tileCount tiles
    // (Donut_GetTexturePackedMipTileCount) from byteOffset in a heap, or unmaps them (heap null).
    DONUT_API void Donut_TileMappingsAddPackedMips(TileMappings* tileMappings, int firstPackedMip, int tileCount, nvrhi::IHeap* heap,
        double byteOffset)
    {
        TileMappings::Tile tile;
        tile.heap = heap;
        tile.coordinate.mipLevel = static_cast<uint16_t>(firstPackedMip);
        tile.byteOffset = static_cast<uint64_t>(byteOffset);
        tile.packedTileCount = static_cast<uint32_t>(tileCount);
        tileMappings->tiles.push_back(tile);
    }

    // Applies the mappings to a tiled texture, on the graphics queue, after the work submitted to
    // it before; frees them. Vulkan's sparse binding isn't ordered with the queue's other work: there
    // the device is idle before and after.
    DONUT_API void Donut_ApplyTileMappings(App* app, nvrhi::ITexture* texture, TileMappings* tileMappings)
    {
        std::unique_ptr<TileMappings> mappings(tileMappings);
        nvrhi::IDevice* device = app->device();

        // A mapping per heap (and one for the tiles to unmap), in the order the tiles came.
        std::vector<nvrhi::IHeap*> heaps;
        std::vector<std::vector<size_t>> heapTiles;
        for (size_t i = 0; i < mappings->tiles.size(); i++)
        {
            const auto found = std::find(heaps.begin(), heaps.end(), mappings->tiles[i].heap);
            if (found == heaps.end())
            {
                heaps.push_back(mappings->tiles[i].heap);
                heapTiles.push_back({ i });
            }
            else
                heapTiles[found - heaps.begin()].push_back(i);
        }

        // One tile per region (D3D12 reads the region's size in texels, rounded up to tiles, Vulkan
        // in tiles), or the packed levels' tiles as one range.
        std::vector<std::vector<nvrhi::TiledTextureCoordinate>> coordinates(heaps.size());
        std::vector<std::vector<nvrhi::TiledTextureRegion>> regions(heaps.size());
        std::vector<std::vector<uint64_t>> byteOffsets(heaps.size());
        std::vector<nvrhi::TextureTilesMapping> tilesMappings(heaps.size());
        for (size_t h = 0; h < heaps.size(); h++)
        {
            for (size_t i : heapTiles[h])
            {
                coordinates[h].push_back(mappings->tiles[i].coordinate);
                nvrhi::TiledTextureRegion region;
                region.width = 1;
                region.height = 1;
                region.depth = 1;
                region.tilesNum = mappings->tiles[i].packedTileCount;
                regions[h].push_back(region);
                byteOffsets[h].push_back(mappings->tiles[i].byteOffset);
            }
            tilesMappings[h].tiledTextureCoordinates = coordinates[h].data();
            tilesMappings[h].tiledTextureRegions = regions[h].data();
            tilesMappings[h].byteOffsets = byteOffsets[h].data();
            tilesMappings[h].numTextureRegions = static_cast<uint32_t>(coordinates[h].size());
            tilesMappings[h].heap = heaps[h];
        }

        const bool vulkan = device->getGraphicsAPI() == nvrhi::GraphicsAPI::VULKAN;
        if (vulkan)
            WaitForIdleSynchronized(device);
        device->updateTextureTileMappings(texture, tilesMappings.data(),
            static_cast<uint32_t>(tilesMappings.size()));
        if (vulkan)
            WaitForIdleSynchronized(device);
    }

    // The first level of a DDS file (path relative to the executable's directory) in a staging
    // texture: memory on the CPU's side that the GPU copies from (Donut_CopyStagingTextureRegion).
    // Null (after logging why) on failure.
    DONUT_API nvrhi::IStagingTexture* Donut_LoadStagingTexture(App* app, const char* path)
    {
        const std::filesystem::path filePath = GetExecutablePath().parent_path() / path;
        donut::vfs::NativeFileSystem fs;
        donut::engine::TextureData texture;
        texture.data = fs.readFile(filePath);
        if (!texture.data || !donut::engine::LoadDDSTextureFromMemory(texture) || texture.dataLayout.empty()
            || texture.dataLayout[0].empty())
        {
            donut::log::error("Cannot read %s", filePath.generic_string().c_str());
            return nullptr;
        }

        nvrhi::TextureDesc desc;
        desc.width = texture.width;
        desc.height = texture.height;
        desc.format = texture.format;
        desc.dimension = nvrhi::TextureDimension::Texture2D;
        desc.debugName = path;

        App* a = app;
        nvrhi::StagingTextureHandle staging = a->device()->createStagingTexture(desc, nvrhi::CpuAccessMode::Write);
        if (!staging)
            return nullptr;

        size_t rowPitch = 0;
        auto* mapped = static_cast<uint8_t*>(a->device()->mapStagingTexture(staging, nvrhi::TextureSlice(),
            nvrhi::CpuAccessMode::Write, &rowPitch));
        if (!mapped)
            return nullptr;
        const donut::engine::TextureSubresourceData& level = texture.dataLayout[0][0];
        const auto* source = static_cast<const uint8_t*>(texture.data->data()) + level.dataOffset;
        const size_t rowBytes = std::min(rowPitch, level.rowPitch);
        for (uint32_t row = 0; row < texture.height; row++)
            memcpy(mapped + row * rowPitch, source + row * level.rowPitch, rowBytes);
        a->device()->unmapStagingTexture(staging);
        return a->Own(staging);
    }

    DONUT_API int Donut_GetStagingTextureWidth(nvrhi::IStagingTexture* stagingTexture)
    {
        return static_cast<int>(stagingTexture->getDesc().width);
    }

    DONUT_API int Donut_GetStagingTextureHeight(nvrhi::IStagingTexture* stagingTexture)
    {
        return static_cast<int>(stagingTexture->getDesc().height);
    }

    // Copies width x height texels at (srcX, srcY) of a staging texture's first level to (dstX, dstY)
    // of level dstMip of a texture.
    DONUT_API void Donut_CopyStagingTextureRegion(nvrhi::ICommandList* commandList, nvrhi::ITexture* dstTexture, int dstMip, int dstX, int dstY,
        nvrhi::IStagingTexture* stagingTexture, int srcX, int srcY, int width, int height)
    {
        nvrhi::TextureSlice dst;
        dst.x = static_cast<uint32_t>(dstX);
        dst.y = static_cast<uint32_t>(dstY);
        dst.width = static_cast<uint32_t>(width);
        dst.height = static_cast<uint32_t>(height);
        dst.depth = 1;
        dst.mipLevel = static_cast<uint32_t>(dstMip);
        nvrhi::TextureSlice src = dst;
        src.x = static_cast<uint32_t>(srcX);
        src.y = static_cast<uint32_t>(srcY);
        src.mipLevel = 0;
        commandList->copyTexture(dstTexture, dst,
            stagingTexture, src);
    }

    // Same, between levels of textures (the same texture's other levels too).
    DONUT_API void Donut_CopyTextureRegion(nvrhi::ICommandList* commandList, nvrhi::ITexture* dstTexture, int dstMip, int dstX, int dstY,
        nvrhi::ITexture* srcTexture, int srcMip, int srcX, int srcY, int width, int height)
    {
        nvrhi::TextureSlice dst;
        dst.x = static_cast<uint32_t>(dstX);
        dst.y = static_cast<uint32_t>(dstY);
        dst.width = static_cast<uint32_t>(width);
        dst.height = static_cast<uint32_t>(height);
        dst.depth = 1;
        dst.mipLevel = static_cast<uint32_t>(dstMip);
        nvrhi::TextureSlice src = dst;
        src.x = static_cast<uint32_t>(srcX);
        src.y = static_cast<uint32_t>(srcY);
        src.mipLevel = static_cast<uint32_t>(srcMip);
        commandList->copyTexture(dstTexture, dst,
            srcTexture, src);
    }

    // Triangle-list pipeline for a framebuffer's layout (Donut_CreateFramebuffer), with an input
    // layout and one binding layout, and NVRHI's default render state: depth test (less) and
    // depth writes on, back faces culled (clockwise triangles are front faces). Returns null on
    // failure.
    DONUT_API nvrhi::IGraphicsPipeline* Donut_CreateGraphicsPipelineForFramebuffer(App* app, nvrhi::IFramebuffer* framebuffer, nvrhi::IShader* vertexShader, nvrhi::IShader* pixelShader,
        nvrhi::IInputLayout* inputLayout, nvrhi::IBindingLayout* bindingLayout)
    {
        nvrhi::GraphicsPipelineDesc desc;
        desc.VS = vertexShader;
        desc.PS = pixelShader;
        desc.inputLayout = inputLayout;
        desc.bindingLayouts = { bindingLayout };
        desc.primType = nvrhi::PrimitiveType::TriangleList;

        App* a = app;
        return a->Own(a->device()->createGraphicsPipeline(desc,
            framebuffer->getFramebufferInfo()));
    }

    // Graphics pipelines of any shape: a description built up with the Donut_GraphicsPipeline*
    // functions below, then consumed (freed) by Donut_CreateGraphicsPipelineFromDesc. It starts as
    // a triangle list with NVRHI's default render state: depth test (less) and depth writes on,
    // back faces culled (clockwise triangles are front faces), solid fill, no blending.
    DONUT_API PipelineDesc* Donut_CreateGraphicsPipelineDesc(nvrhi::IShader* vertexShader, nvrhi::IShader* pixelShader)
    {
        auto* desc = new PipelineDesc();
        desc->VS = vertexShader;
        desc->PS = pixelShader;
        desc->primType = nvrhi::PrimitiveType::TriangleList;
        return desc;
    }

    // Same, for a meshlet pipeline (Donut_CreateMeshletPipelineFromDesc): amplification (optional),
    // mesh and pixel shaders, the rest set with the same functions. Its primitive type is what the
    // mesh shader outputs (its outputtopology).
    DONUT_API PipelineDesc* Donut_CreateMeshletPipelineDesc(nvrhi::IShader* amplificationShader, nvrhi::IShader* meshShader, nvrhi::IShader* pixelShader)
    {
        auto* desc = new PipelineDesc();
        desc->AS = amplificationShader;
        desc->MS = meshShader;
        desc->PS = pixelShader;
        desc->primType = nvrhi::PrimitiveType::TriangleList;
        return desc;
    }

    // A geometry shader between the vertex (or domain) shader and the rasterizer.
    DONUT_API void Donut_GraphicsPipelineSetGeometryShader(PipelineDesc* graphicsPipelineDesc, nvrhi::IShader* geometryShader)
    {
        graphicsPipelineDesc->GS = geometryShader;
    }

    DONUT_API void Donut_GraphicsPipelineAddBindingLayout(PipelineDesc* graphicsPipelineDesc, nvrhi::IBindingLayout* bindingLayout)
    {
        graphicsPipelineDesc->bindingLayouts.push_back(
            bindingLayout);
    }

    DONUT_API void Donut_GraphicsPipelineSetInputLayout(PipelineDesc* graphicsPipelineDesc, nvrhi::IInputLayout* inputLayout)
    {
        graphicsPipelineDesc->inputLayout = inputLayout;
    }

    // primitiveType: an nvrhi::PrimitiveType value.
    DONUT_API void Donut_GraphicsPipelineSetPrimitiveType(PipelineDesc* graphicsPipelineDesc, int primitiveType)
    {
        graphicsPipelineDesc->primType = static_cast<nvrhi::PrimitiveType>(primitiveType);
    }

    // Hull and domain shaders, drawing patches of controlPoints vertices.
    DONUT_API void Donut_GraphicsPipelineSetTessellation(PipelineDesc* graphicsPipelineDesc, nvrhi::IShader* hullShader, nvrhi::IShader* domainShader,
        int controlPoints)
    {
        PipelineDesc* desc = graphicsPipelineDesc;
        desc->HS =hullShader;
        desc->DS = domainShader;
        desc->primType = nvrhi::PrimitiveType::PatchList;
        desc->patchControlPoints = static_cast<uint32_t>(controlPoints);
    }

    static_assert(int(nvrhi::ComparisonFunc::Never) == 1 && int(nvrhi::ComparisonFunc::Greater) == 5
        && int(nvrhi::ComparisonFunc::Always) == 8);

    // depthFunc: an nvrhi::ComparisonFunc value.
    DONUT_API void Donut_GraphicsPipelineSetDepthState(PipelineDesc* graphicsPipelineDesc, int testEnable, int writeEnable, int depthFunc)
    {
        nvrhi::DepthStencilState& state = graphicsPipelineDesc->renderState.depthStencilState;
        state.depthTestEnable = testEnable != 0;
        state.depthWriteEnable = writeEnable != 0;
        state.depthFunc = static_cast<nvrhi::ComparisonFunc>(depthFunc);
    }

    // The depth bounds test: pixels whose depth target value is outside the draw's bounds
    // (Donut_DrawSetDepthBounds) are discarded. Requires Donut_HasDepthBoundsTest.
    DONUT_API void Donut_GraphicsPipelineSetDepthBoundsTest(PipelineDesc* graphicsPipelineDesc, bool enable)
    {
        graphicsPipelineDesc->renderState.depthStencilState.depthBoundsTestEnable = enable != 0;
    }

    static_assert(int(nvrhi::RasterCullMode::Back) == 0 && int(nvrhi::RasterCullMode::Front) == 1
        && int(nvrhi::RasterCullMode::None) == 2);
    static_assert(int(nvrhi::RasterFillMode::Solid) == 0 && int(nvrhi::RasterFillMode::Wireframe) == 1);

    // cullMode, fillMode: nvrhi::RasterCullMode and nvrhi::RasterFillMode values.
    DONUT_API void Donut_GraphicsPipelineSetRasterState(PipelineDesc* graphicsPipelineDesc, int cullMode, int fillMode,
        int frontCounterClockwise)
    {
        nvrhi::RasterState& state = graphicsPipelineDesc->renderState.rasterState;
        state.cullMode = static_cast<nvrhi::RasterCullMode>(cullMode);
        state.fillMode = static_cast<nvrhi::RasterFillMode>(fillMode);
        state.frontCounterClockwise = frontCounterClockwise != 0;
    }

    // Whether draws are clipped to their scissor rectangle (Donut_DrawSetScissor): NVRHI's D3D12 and
    // D3D11 backends apply it only to pipelines that enable it; Vulkan always does.
    DONUT_API void Donut_GraphicsPipelineSetScissorEnable(PipelineDesc* graphicsPipelineDesc, bool enable)
    {
        graphicsPipelineDesc->renderState.rasterState.scissorEnable = enable != 0;
    }

    // Whether primitives are clipped at the near and far planes (Vulkan's default, as without
    // VK_EXT_depth_clip_enable) or not (NVRHI's default: on D3D, depth beyond them is clamped and
    // what's between the eye and the near plane drawn). Off by default.
    DONUT_API void Donut_GraphicsPipelineSetDepthClip(PipelineDesc* graphicsPipelineDesc, bool enable)
    {
        graphicsPipelineDesc->renderState.rasterState.depthClipEnable = enable != 0;
    }

    // Depth bias: depthBias units of the depth format's resolution, plus slopeScaledDepthBias times
    // the triangle's depth slope, clamped to depthBiasClamp in magnitude (0 for no clamp).
    DONUT_API void Donut_GraphicsPipelineSetDepthBias(PipelineDesc* graphicsPipelineDesc, int depthBias, double depthBiasClamp,
        double slopeScaledDepthBias)
    {
        nvrhi::RasterState& state = graphicsPipelineDesc->renderState.rasterState;
        state.depthBias = depthBias;
        state.depthBiasClamp = float(depthBiasClamp);
        state.slopeScaledDepthBias = float(slopeScaledDepthBias);
    }

    // Conservative rasterization (enable non-zero; requires Feature.ConservativeRasterization): every
    // pixel a triangle touches at all is drawn. extraOverestimation enlarges the triangles further,
    // in pixels, on Vulkan (extraPrimitiveOverestimationSize, clamped to the device's maximum); D3D
    // has no such setting.
    DONUT_API void Donut_GraphicsPipelineSetConservativeRaster(PipelineDesc* graphicsPipelineDesc, bool enable, double extraOverestimation)
    {
        nvrhi::RasterState& state = graphicsPipelineDesc->renderState.rasterState;
        state.conservativeRasterEnable = enable != 0;
        state.conservativeRasterExtraOverestimation = float(extraOverestimation);
    }

    // Primitive restart: strips restart at the largest index of indexFormat (Format R16_UINT:
    // 0xFFFF, R32_UINT: 0xFFFFFFFF; UNKNOWN for none), the format of the index buffers the pipeline
    // draws with (D3D12 needs it; D3D11 always restarts strips).
    DONUT_API void Donut_GraphicsPipelineSetPrimitiveRestart(PipelineDesc* graphicsPipelineDesc, int indexFormat)
    {
        graphicsPipelineDesc->primitiveRestartIndexFormat = static_cast<nvrhi::Format>(indexFormat);
    }

    // How lines are drawn: their rasterization mode (LineRasterizationMode: 0 default, 1
    // rectangular, 2 Bresenham, 3 smooth; Donut_GetLineRasterizationModes tells which the device
    // has), width (up to Donut_GetMaxLineWidth) and stipple (stippleEnable non-zero: each bit of the
    // 16-bit pattern, from the lowest, a run of stippleFactor pixels drawn if set). D3D draws
    // rectangular lines as quadrilateral lines (multisampling on), Bresenham ones aliased, smooth ones
    // alpha antialiased; it has no width or stipple.
    DONUT_API void Donut_GraphicsPipelineSetLineRasterization(PipelineDesc* graphicsPipelineDesc, int mode, double width, int stippleEnable,
        int stippleFactor, int stipplePattern)
    {
        nvrhi::RasterState& state = graphicsPipelineDesc->renderState.rasterState;
        state.lineRasterizationMode = static_cast<nvrhi::LineRasterizationMode>(mode);
        state.lineWidth = float(width);
        state.setLineStipple(stippleEnable != 0, uint32_t(stippleFactor), uint16_t(stipplePattern));
        state.multisampleEnable = state.lineRasterizationMode == nvrhi::LineRasterizationMode::Rectangular;
        state.antialiasedLineEnable = state.lineRasterizationMode == nvrhi::LineRasterizationMode::Smooth;
    }

    // Which channels every color target writes: ColorMask bits (red 1, green 2, blue 4, alpha 8; 0 for
    // none, e.g. for a pass whose pixel shader only writes UAVs).
    DONUT_API void Donut_GraphicsPipelineSetColorWriteMask(PipelineDesc* graphicsPipelineDesc, int mask)
    {
        for (nvrhi::BlendState::RenderTarget& target : graphicsPipelineDesc->renderState.blendState.targets)
            target.setColorWriteMask(static_cast<nvrhi::ColorMask>(mask));
    }

    // The channels one render target (SV_Target<target>) is written in (ColorMask bits; 0 writes
    // nothing to it).
    DONUT_API void Donut_GraphicsPipelineSetTargetColorWriteMask(PipelineDesc* graphicsPipelineDesc, int target, int mask)
    {
        graphicsPipelineDesc->renderState.blendState.targets[target]
            .setColorWriteMask(static_cast<nvrhi::ColorMask>(mask));
    }

    // Blending of one render target (SV_Target<target>) on or off, its factors and operations as they
    // are (after Donut_GraphicsPipelineSetBlendState: a target written over while the others blend).
    DONUT_API void Donut_GraphicsPipelineSetTargetBlendEnable(PipelineDesc* graphicsPipelineDesc, int target, bool enable)
    {
        graphicsPipelineDesc->renderState.blendState.targets[target].setBlendEnable(enable != 0);
    }

    // A logic operation (a LogicOp value: nvrhi::LogicOp, Vulkan's order) between the pixel shader's
    // output and the targets' bits, instead of blending (Donut_HasLogicOps; UINT and UNORM targets).
    DONUT_API void Donut_GraphicsPipelineSetLogicOp(PipelineDesc* graphicsPipelineDesc, bool enable, int logicOp)
    {
        nvrhi::BlendState& state = graphicsPipelineDesc->renderState.blendState;
        state.logicOpEnable = enable != 0;
        state.logicOp = static_cast<nvrhi::LogicOp>(logicOp);
    }

    // Alpha to coverage: in a multisampled framebuffer, the pixel shader's alpha (of the first color
    // target) becomes the share of the pixel's samples written (D3D's AlphaToCoverageEnable, Vulkan's
    // alphaToCoverageEnable). Off by default.
    DONUT_API void Donut_GraphicsPipelineSetAlphaToCoverage(PipelineDesc* graphicsPipelineDesc, bool enable)
    {
        graphicsPipelineDesc->renderState.blendState.alphaToCoverageEnable = enable != 0;
    }

    // Blending of every color target with blendMode (a BlendMode value, see SetBlendMode).
    DONUT_API void Donut_GraphicsPipelineSetBlendMode(PipelineDesc* graphicsPipelineDesc, int blendMode)
    {
        for (nvrhi::BlendState::RenderTarget& target : graphicsPipelineDesc->renderState.blendState.targets)
            SetBlendMode(target, blendMode);
    }

    // Blending of every color target, on or off (enable), by blend factors (nvrhi::BlendFactor
    // values) and operations (nvrhi::BlendOp values) of the color and of the alpha. The color
    // write mask stays.
    DONUT_API void Donut_GraphicsPipelineSetBlendState(PipelineDesc* graphicsPipelineDesc, bool enable, int srcBlend, int destBlend,
        int blendOp, int srcBlendAlpha, int destBlendAlpha, int blendOpAlpha)
    {
        for (nvrhi::BlendState::RenderTarget& target : graphicsPipelineDesc->renderState.blendState.targets)
        {
            target
                .setBlendEnable(enable != 0)
                .setSrcBlend(static_cast<nvrhi::BlendFactor>(srcBlend))
                .setDestBlend(static_cast<nvrhi::BlendFactor>(destBlend))
                .setBlendOp(static_cast<nvrhi::BlendOp>(blendOp))
                .setSrcBlendAlpha(static_cast<nvrhi::BlendFactor>(srcBlendAlpha))
                .setDestBlendAlpha(static_cast<nvrhi::BlendFactor>(destBlendAlpha))
                .setBlendOpAlpha(static_cast<nvrhi::BlendOp>(blendOpAlpha));
        }
    }

    // An advanced blend operation for the targets that blend, instead of their factors and
    // operations (Vulkan with Donut_GetAdvancedBlendOperations): its number from
    // VK_BLEND_OP_ZERO_EXT (0 Zero, 1 Src, ... 45 Blue; -1 for none), whether the source and the
    // destination colors are premultiplied by their alpha, and their overlap (VkBlendOverlapEXT:
    // 0 uncorrelated, 1 disjoint, 2 conjoint).
    DONUT_API void Donut_GraphicsPipelineSetAdvancedBlendOp(PipelineDesc* graphicsPipelineDesc, int advancedBlendOp, int srcPremultiplied,
        int dstPremultiplied, int overlap)
    {
        graphicsPipelineDesc->renderState.blendState.setAdvancedBlendOp(
            static_cast<int8_t>(advancedBlendOp), srcPremultiplied != 0, dstPremultiplied != 0, static_cast<uint8_t>(overlap));
    }

    // For a framebuffer's layout (Donut_CreateFramebuffer); frees the description. Returns null on
    // failure.
    DONUT_API nvrhi::IGraphicsPipeline* Donut_CreateGraphicsPipelineFromDesc(App* app, PipelineDesc* graphicsPipelineDesc, nvrhi::IFramebuffer* framebuffer)
    {
        std::unique_ptr<PipelineDesc> desc(graphicsPipelineDesc);
        App* a = app;
        return a->Own(a->device()->createGraphicsPipeline(*desc,
            framebuffer->getFramebufferInfo()));
    }

    // Same, for the frame's framebuffer (the back buffer's layout); frees the description. Returns
    // null on failure.
    DONUT_API nvrhi::IGraphicsPipeline* Donut_CreateGraphicsPipelineFromDescForFrame(App* app, PipelineDesc* graphicsPipelineDesc, FrameContext* frame)
    {
        std::unique_ptr<PipelineDesc> desc(graphicsPipelineDesc);
        App* a = app;
        return a->Own(a->device()->createGraphicsPipeline(*desc, frame->framebuffer->getFramebufferInfo()));
    }

    // Owned by the app; null on failure.
    static nvrhi::IMeshletPipeline* CreateMeshletPipeline(App* a, const PipelineDesc& desc, const nvrhi::FramebufferInfo& framebufferInfo)
    {
        nvrhi::MeshletPipelineDesc meshletDesc;
        meshletDesc.primType = desc.primType;
        meshletDesc.AS = desc.AS;
        meshletDesc.MS = desc.MS;
        meshletDesc.PS = desc.PS;
        meshletDesc.renderState = desc.renderState;
        meshletDesc.bindingLayouts = desc.bindingLayouts;
        return a->Own(a->device()->createMeshletPipeline(meshletDesc, framebufferInfo));
    }

    // A meshlet pipeline from a Donut_CreateMeshletPipelineDesc description (which it frees), for a
    // framebuffer's layout; requires nvrhi::Feature::Meshlets. Returns null on failure.
    DONUT_API nvrhi::IMeshletPipeline* Donut_CreateMeshletPipelineFromDesc(App* app, PipelineDesc* graphicsPipelineDesc, nvrhi::IFramebuffer* framebuffer)
    {
        std::unique_ptr<PipelineDesc> desc(graphicsPipelineDesc);
        return CreateMeshletPipeline(app, *desc, framebuffer->getFramebufferInfo());
    }

    // Same, for the frame's framebuffer (the back buffer's layout).
    DONUT_API nvrhi::IMeshletPipeline* Donut_CreateMeshletPipelineFromDescForFrame(App* app, PipelineDesc* graphicsPipelineDesc, FrameContext* frame)
    {
        std::unique_ptr<PipelineDesc> desc(graphicsPipelineDesc);
        return CreateMeshletPipeline(app, *desc, frame->framebuffer->getFramebufferInfo());
    }

    // A binding set for a description (which it frees) from the app's binding cache: created on
    // the first request, reused for identical ones after. Valid until Donut_ClearBindingCache.
    DONUT_API nvrhi::IBindingSet* Donut_GetCachedBindingSet(App* app, nvrhi::BindingSetDesc* bindingSetDesc, nvrhi::IBindingLayout* bindingLayout)
    {
        std::unique_ptr<nvrhi::BindingSetDesc> desc(bindingSetDesc);
        return app->bindingCache()->GetOrCreateBindingSet(*desc, bindingLayout).Get();
    }

    // --- Async compute -----------------------------------------------------------------------

    // A loop that, every intervalMicroseconds, dispatches groupsX x groupsY groups of a compute
    // pipeline on the compute queue (the app needs AppOptions.ComputeQueue), on a C++ worker thread.
    // Each run writes one texture, bound as RWTexture2D at u0, with the run's index (a uint,
    // counting from 0) as push constants at b0; the binding layout must hold exactly those two.
    // Give it textures with Donut_AddAsyncComputeTexture, then start it. Returns null if the
    // device has no compute queue.
    DONUT_API AsyncComputeLoop* Donut_CreateAsyncComputeLoop(App* app, nvrhi::IComputePipeline* computePipeline, nvrhi::IBindingLayout* bindingLayout,
        int groupsX, int groupsY, int intervalMicroseconds)
    {
        App* a = app;
        nvrhi::IDevice* device = a->device();
        if (!device->queryFeatureSupport(nvrhi::Feature::ComputeQueue))
            return nullptr;

        auto loop = std::make_shared<AsyncComputeLoop>();
        loop->device = device;
        loop->pipeline = computePipeline;
        loop->bindingLayout = bindingLayout;
        loop->groupsX = static_cast<uint32_t>(groupsX);
        loop->groupsY = static_cast<uint32_t>(groupsY);
        loop->interval = std::chrono::microseconds(intervalMicroseconds);
        loop->bindings = std::make_unique<donut::engine::BindingCache>(device);
        loop->lifetimeTracker = device->createCommandListLifetimeTracker(nvrhi::CommandQueue::Compute);
        loop->commandList = device->createCommandList(nvrhi::CommandListParameters()
            .setEnableImmediateExecution(false)
            .setQueueType(nvrhi::CommandQueue::Compute)
            .setLifetimeTracker(loop->lifetimeTracker));

        return a->OwnObject(loop);
    }

    // Adds a texture (e.g. from Donut_CreateUAVTexture) for the loop to write; call before starting it.
    DONUT_API void Donut_AddAsyncComputeTexture(AsyncComputeLoop* asyncComputeLoop, nvrhi::ITexture* texture)
    {
        asyncComputeLoop->renderToCompute.Push(texture, 0);
    }

    // Same, with the binding set (from the loop's binding layout) to run the compute pipeline with
    // when writing it: the texture's UAV at u0, the push constants at b0, and anything else the
    // shader reads (e.g. a color map), instead of the loop's own set of the first two.
    DONUT_API void Donut_AddAsyncComputeTextureWithBindingSet(AsyncComputeLoop* asyncComputeLoop, nvrhi::ITexture* texture, nvrhi::IBindingSet* bindingSet)
    {
        auto* loop = asyncComputeLoop;
        loop->textureBindingSets[texture] = bindingSet;
        loop->renderToCompute.Push(texture, 0);
    }

    // The push constants of the runs from now on (byteSize bytes from data, copied during the call;
    // the binding layout's push constants must be that size), instead of the run index.
    DONUT_API void Donut_SetAsyncComputePushConstants(AsyncComputeLoop* asyncComputeLoop, const void* data, int byteSize)
    {
        auto* loop = asyncComputeLoop;
        std::lock_guard lock(loop->pushConstantsMutex);
        loop->pushConstants.assign(static_cast<const uint8_t*>(data), static_cast<const uint8_t*>(data) + byteSize);
    }

    // Non-zero: the worker starts no more runs until resumed (the run under way finishes).
    DONUT_API void Donut_SetAsyncComputeLoopPaused(AsyncComputeLoop* asyncComputeLoop, bool paused)
    {
        asyncComputeLoop->paused = paused != 0;
    }

    // Runs the worker has submitted so far.
    DONUT_API int Donut_GetAsyncComputeRunCount(AsyncComputeLoop* asyncComputeLoop)
    {
        return static_cast<int>(asyncComputeLoop->runCount.load());
    }

    DONUT_API void Donut_StartAsyncComputeLoop(AsyncComputeLoop* asyncComputeLoop)
    {
        auto* loop = asyncComputeLoop;
        loop->thread = std::thread([loop]() { loop->ThreadProc(); });
    }

    // Stops and joins the worker thread; call it before Donut_DestroyApp (releasing or destroying
    // the loop also does).
    DONUT_API void Donut_StopAsyncComputeLoop(AsyncComputeLoop* asyncComputeLoop)
    {
        asyncComputeLoop->Stop();
    }

    // Inside a render callback: if the loop finished a texture, switches to it (making the frame's
    // command list wait for the compute queue) and returns the texture shown until then to the
    // loop. Returns the texture to show this frame, null until the first one is ready.
    DONUT_API nvrhi::ITexture* Donut_AcquireAsyncComputeTexture(AsyncComputeLoop* asyncComputeLoop, FrameContext* frame)
    {
        auto* loop = asyncComputeLoop;

        nvrhi::TextureHandle newTexture;
        uint64_t newTextureLastUse = 0;
        if (loop->computeToRender.TryPop(newTexture, newTextureLastUse))
        {
            loop->current.Swap(newTexture);
            // The previous frame was the last to use the texture shown until now.
            if (newTexture)
                loop->renderToCompute.Push(std::move(newTexture), frame->previousSubmission);

            loop->device->queueWaitForCommandList(nvrhi::CommandQueue::Graphics, nvrhi::CommandQueue::Compute, newTextureLastUse);
        }

        return loop->current.Get();
    }

    // --- Command lists (for work outside render passes, e.g. in a headless app) --------------

    DONUT_API nvrhi::ICommandList* Donut_CreateCommandList(App* app)
    {
        App* a = app;
        return a->Own(a->device()->createCommandList());
    }

    DONUT_API void Donut_OpenCommandList(nvrhi::ICommandList* commandList)
    {
        commandList->open();
    }

    DONUT_API void Donut_CloseCommandList(nvrhi::ICommandList* commandList)
    {
        commandList->close();
    }

    // The app holds the command list until the GPU has finished it (App::ExecuteCommandList), so
    // it can be released right after.
    DONUT_API void Donut_ExecuteCommandList(App* app, nvrhi::ICommandList* commandList)
    {
        app->ExecuteCommandList(commandList);
    }

    // Draws vertexCount vertices (no vertex buffers, e.g. a triangle over the target from
    // SV_VertexID) with a graphics pipeline into a framebuffer, all of it, with one binding set:
    // for drawing outside the frames, e.g. into a texture's levels at load time.
    DONUT_API void Donut_CommandListDraw(nvrhi::ICommandList* commandList, nvrhi::IGraphicsPipeline* pipeline, nvrhi::IFramebuffer* framebuffer, nvrhi::IBindingSet* bindingSet, int vertexCount)
    {
        auto* fb = framebuffer;
        nvrhi::GraphicsState state;
        state.pipeline = pipeline;
        state.framebuffer = fb;
        state.viewport.addViewportAndScissorRect(fb->getFramebufferInfo().getViewport());
        if (bindingSet)
            state.bindings = { bindingSet };
        nvrhi::ICommandList* list = commandList;
        list->setGraphicsState(state);
        list->draw(nvrhi::DrawArguments().setVertexCount(static_cast<uint32_t>(vertexCount)));
    }

    // A command list for the compute queue (the app needs AppOptions.ComputeQueue), to record each
    // frame and run with Donut_ExecuteFrameComputeWork. Returns null if there's no compute queue.
    DONUT_API nvrhi::ICommandList* Donut_CreateComputeQueueCommandList(App* app)
    {
        App* a = app;
        nvrhi::IDevice* device = a->device();
        if (!device->queryFeatureSupport(nvrhi::Feature::ComputeQueue))
            return nullptr;
        return a->Own(device->createCommandList(nvrhi::CommandListParameters()
            .setEnableImmediateExecution(false)
            .setQueueType(nvrhi::CommandQueue::Compute)));
    }

    // Blocks the CPU until the GPU has finished all submitted work.
    DONUT_API void Donut_WaitForIdle(App* app)
    {
        App* a = app;
        WaitForIdleSynchronized(a->device());
        a->RetireCommandLists();
    }

    // Uploads byteSize bytes from data (copied during the call) into buffer.
    DONUT_API void Donut_WriteBuffer(nvrhi::ICommandList* commandList, nvrhi::IBuffer* buffer, const void* data, int byteSize)
    {
        commandList->writeBuffer(buffer, data, static_cast<size_t>(byteSize));
    }

    // byteSize bytes of data into a (non-volatile) buffer at byteOffset, e.g. a constant buffer's
    // uints after its floats.
    DONUT_API void Donut_WriteBufferAt(nvrhi::ICommandList* commandList, nvrhi::IBuffer* buffer, int byteOffset, const void* data, int byteSize)
    {
        commandList->writeBuffer(buffer, data, static_cast<size_t>(byteSize),
            static_cast<uint64_t>(byteOffset));
    }

    DONUT_API void Donut_CopyBuffer(nvrhi::ICommandList* commandList, nvrhi::IBuffer* dst, int dstOffset, nvrhi::IBuffer* src, int srcOffset, int byteSize)
    {
        commandList->copyBuffer(dst, static_cast<uint64_t>(dstOffset),
            src, static_cast<uint64_t>(srcOffset), static_cast<uint64_t>(byteSize));
    }

    // Same as Donut_Dispatch, with a descriptor table (Donut_GetDescriptorTable) bound after the
    // binding set, for pipelines with a bindless layout second.
    DONUT_API void Donut_DispatchWithDescriptorTable(nvrhi::ICommandList* commandList, nvrhi::IComputePipeline* computePipeline, nvrhi::IBindingSet* bindingSet, nvrhi::IDescriptorTable* descriptorTable,
        int groupsX, int groupsY, int groupsZ)
    {
        auto state = nvrhi::ComputeState()
            .setPipeline(computePipeline)
            .addBindingSet(bindingSet)
            .addBindingSet(descriptorTable);

        nvrhi::ICommandList* cl = commandList;
        cl->setComputeState(state);
        cl->dispatch(static_cast<uint32_t>(groupsX), static_cast<uint32_t>(groupsY), static_cast<uint32_t>(groupsZ));
    }

    DONUT_API void Donut_Dispatch(nvrhi::ICommandList* commandList, nvrhi::IComputePipeline* computePipeline, nvrhi::IBindingSet* bindingSet, int groupsX, int groupsY, int groupsZ)
    {
        auto state = nvrhi::ComputeState()
            .setPipeline(computePipeline)
            .addBindingSet(bindingSet);

        nvrhi::ICommandList* cl = commandList;
        cl->setComputeState(state);
        cl->dispatch(static_cast<uint32_t>(groupsX), static_cast<uint32_t>(groupsY), static_cast<uint32_t>(groupsZ));
    }

    // Same, with two binding sets.
    DONUT_API void Donut_DispatchWithBindingSets(nvrhi::ICommandList* commandList, nvrhi::IComputePipeline* computePipeline, nvrhi::IBindingSet* bindingSet,
        nvrhi::IBindingSet* secondBindingSet, int groupsX, int groupsY, int groupsZ)
    {
        auto state = nvrhi::ComputeState()
            .setPipeline(computePipeline)
            .addBindingSet(bindingSet)
            .addBindingSet(secondBindingSet);

        nvrhi::ICommandList* cl = commandList;
        cl->setComputeState(state);
        cl->dispatch(static_cast<uint32_t>(groupsX), static_cast<uint32_t>(groupsY), static_cast<uint32_t>(groupsZ));
    }

    // Same, with byteSize bytes of push constants from data (the binding set's
    // Donut_BindPushConstants item).
    DONUT_API void Donut_DispatchWithPushConstants(nvrhi::ICommandList* commandList, nvrhi::IComputePipeline* computePipeline, nvrhi::IBindingSet* bindingSet,
        const void* data, int byteSize, int groupsX, int groupsY, int groupsZ)
    {
        auto state = nvrhi::ComputeState()
            .setPipeline(computePipeline)
            .addBindingSet(bindingSet);

        nvrhi::ICommandList* cl = commandList;
        cl->setComputeState(state);
        cl->setPushConstants(data, static_cast<size_t>(byteSize));
        cl->dispatch(static_cast<uint32_t>(groupsX), static_cast<uint32_t>(groupsY), static_cast<uint32_t>(groupsZ));
    }

    // Same, with a descriptor table bound after the binding set (Donut_DispatchWithDescriptorTable's).
    DONUT_API void Donut_DispatchWithDescriptorTableAndPushConstants(nvrhi::ICommandList* commandList, nvrhi::IComputePipeline* computePipeline,
        nvrhi::IBindingSet* bindingSet, nvrhi::IDescriptorTable* descriptorTable, const void* data, int byteSize, int groupsX, int groupsY, int groupsZ)
    {
        auto state = nvrhi::ComputeState()
            .setPipeline(computePipeline)
            .addBindingSet(bindingSet)
            .addBindingSet(descriptorTable);

        nvrhi::ICommandList* cl = commandList;
        cl->setComputeState(state);
        cl->setPushConstants(data, static_cast<size_t>(byteSize));
        cl->dispatch(static_cast<uint32_t>(groupsX), static_cast<uint32_t>(groupsY), static_cast<uint32_t>(groupsZ));
    }

    // Fills a depth texture (Donut_CreateRenderTargetTexture) with `depth`.
    DONUT_API void Donut_ClearDepth(nvrhi::ICommandList* commandList, nvrhi::ITexture* depthTexture, double depth)
    {
        commandList->clearDepthStencilTexture(depthTexture,
            nvrhi::AllSubresources, true, float(depth), false, 0);
    }

    // Fills a color texture (Donut_CreateRenderTargetTexture) with r, g, b, a.
    DONUT_API void Donut_ClearTextureFloat(nvrhi::ICommandList* commandList, nvrhi::ITexture* texture, double r, double g, double b, double a)
    {
        commandList->clearTextureFloat(texture, nvrhi::AllSubresources,
            nvrhi::Color(float(r), float(g), float(b), float(a)));
    }

    // Names the commands recorded until the matching Donut_EndMarker, for GPU debuggers and profilers.
    DONUT_API void Donut_BeginMarker(nvrhi::ICommandList* commandList, const char* name)
    {
        commandList->beginMarker(name);
    }

    DONUT_API void Donut_EndMarker(nvrhi::ICommandList* commandList)
    {
        commandList->endMarker();
    }

    // --- GPU timer queries ---------------------------------------------------------------------

    // Measures the GPU time between Donut_BeginTimerQuery and Donut_EndTimerQuery. Returns null on
    // failure.
    DONUT_API nvrhi::ITimerQuery* Donut_CreateTimerQuery(App* app)
    {
        App* a = app;
        return a->Own(a->device()->createTimerQuery());
    }

    // Makes a query that has been read (or never used) ready to measure again.
    DONUT_API void Donut_ResetTimerQuery(App* app, nvrhi::ITimerQuery* timerQuery)
    {
        app->device()->resetTimerQuery(timerQuery);
    }

    DONUT_API void Donut_BeginTimerQuery(nvrhi::ICommandList* commandList, nvrhi::ITimerQuery* timerQuery)
    {
        commandList->beginTimerQuery(timerQuery);
    }

    DONUT_API void Donut_EndTimerQuery(nvrhi::ICommandList* commandList, nvrhi::ITimerQuery* timerQuery)
    {
        commandList->endTimerQuery(timerQuery);
    }

    // Non-zero once the GPU has finished the measured commands.
    DONUT_API int Donut_PollTimerQuery(App* app, nvrhi::ITimerQuery* timerQuery)
    {
        return app->device()->pollTimerQuery(timerQuery) ? 1 : 0;
    }

    // The measured time in seconds; waits for the GPU unless Donut_PollTimerQuery returned non-zero.
    DONUT_API double Donut_GetTimerQueryTime(App* app, nvrhi::ITimerQuery* timerQuery)
    {
        return app->device()->getTimerQueryTime(timerQuery);
    }

    // --- Render passes -----------------------------------------------------------------------

    // Adds a pass drawn after the previously added ones. The app owns it; set its callbacks
    // with the functions below.
    DONUT_API TsRenderPass* Donut_AddPass(App* app)
    {
        App* a = app;
        a->passes.push_back(std::make_unique<TsRenderPass>(a->deviceManager.get()));
        TsRenderPass* pass = a->passes.back().get();
        a->deviceManager->AddRenderPassToBack(pass);
        return pass;
    }

    // By default (as in Donut) animation and rendering pause while the window is unfocused.
    DONUT_API void Donut_SetRunWhenUnfocused(TsRenderPass* pass, bool enabled)
    {
        pass->m_RunWhenUnfocused = enabled != 0;
    }

    DONUT_API void Donut_SetRenderCallback(TsRenderPass* pass, RenderFn method, void* thisVal)
    {
        pass->m_Render = { method, thisVal };
    }

    DONUT_API void Donut_SetAnimateCallback(TsRenderPass* pass, AnimateFn method, void* thisVal)
    {
        pass->m_Animate = { method, thisVal };
    }

    // Called before the swap chain is resized; release framebuffer-dependent resources here.
    DONUT_API void Donut_SetBackBufferResizingCallback(TsRenderPass* pass, VoidFn method, void* thisVal)
    {
        pass->m_BackBufferResizing = { method, thisVal };
    }

    // Keys go to the most recently added pass first; the callback returns non-zero if it
    // handled the key, and then passes added before it don't see it.
    DONUT_API void Donut_SetKeyboardCallback(TsRenderPass* pass, KeyboardFn method, void* thisVal)
    {
        pass->m_Keyboard = { method, thisVal };
    }

    // Mouse position in window pixels; same return convention as the keyboard callback.
    DONUT_API void Donut_SetMousePosCallback(TsRenderPass* pass, MousePosFn method, void* thisVal)
    {
        pass->m_MousePos = { method, thisVal };
    }

    // GLFW mouse button and action values; same return convention as the keyboard callback.
    DONUT_API void Donut_SetMouseButtonCallback(TsRenderPass* pass, MouseButtonFn method, void* thisVal)
    {
        pass->m_MouseButton = { method, thisVal };
    }

    // Scroll offsets; same return convention as the keyboard callback.
    DONUT_API void Donut_SetMouseScrollCallback(TsRenderPass* pass, MouseScrollFn method, void* thisVal)
    {
        pass->m_MouseScroll = { method, thisVal };
    }

    // --- ImGui --------------------------------------------------------------------------------

    // Adds Donut's ImGui renderer as a pass drawn after the previously added ones (on top), which
    // sees input before them; buildUI is called every frame to build the UI with the Donut_ImGui*
    // functions below. Returns null if the renderer can't be initialized.
    DONUT_API TsImGuiPass* Donut_AddImGuiPass(App* app, VoidFn buildUI, void* thisVal)
    {
        App* a = app;
        auto pass = std::make_unique<TsImGuiPass>(a->deviceManager.get());
        if (!pass->Init(a->shaderFactory))
            return nullptr;
        pass->m_BuildUI = { buildUI, thisVal };

        TsImGuiPass* raw = pass.get();
        a->otherPasses.push_back(std::move(pass));
        a->deviceManager->AddRenderPassToBack(raw);
        return raw;
    }

    // Draws the UI into framebuffer (e.g. an HDR scene's, Donut_CreateFramebuffer) instead of the
    // back buffer, from the next frame on; null: the back buffer again. Passes added after the
    // ImGui pass draw after it (e.g. one that takes that framebuffer's texture to the back buffer).
    DONUT_API void Donut_SetImGuiPassFramebuffer(TsImGuiPass* imguiPass, nvrhi::IFramebuffer* framebuffer)
    {
        imguiPass->m_Framebuffer = framebuffer;
    }

    // Same, as a layer: the UI's premultiplied color and coverage, to composite later (see imgui.d.ts).
    DONUT_API void Donut_SetImGuiPassLayerFramebuffer(TsImGuiPass* imguiPass, nvrhi::IFramebuffer* framebuffer)
    {
        imguiPass->SetLayerFramebuffer(framebuffer);
    }

    // Keyboard navigation of the ImGui windows (Tab, arrows, Enter or Space to activate, Escape),
    // as ImGuiConfigFlags_NavEnableKeyboard; after Donut_AddImGuiPass (which creates the context).
    // ImGui then takes the keyboard while one of its windows has the focus.
    DONUT_API void Donut_ImGuiSetKeyboardNavigation(bool enable)
    {
        ImGuiIO& io = ImGui::GetIO();
        if (enable)
            io.ConfigFlags |= ImGuiConfigFlags_NavEnableKeyboard;
        else
            io.ConfigFlags &= ~ImGuiConfigFlags_NavEnableKeyboard;
    }

    // Only inside the buildUI callback.
    DONUT_API void Donut_ImGuiSetNextWindowPos(double x, double y)
    {
        ImGui::SetNextWindowPos(ImVec2(float(x), float(y)), 0);
    }

    // The next window's size limits, in pixels.
    DONUT_API void Donut_ImGuiSetNextWindowSizeConstraints(double minWidth, double minHeight, double maxWidth, double maxHeight)
    {
        ImGui::SetNextWindowSizeConstraints(ImVec2(float(minWidth), float(minHeight)), ImVec2(float(maxWidth), float(maxHeight)));
    }

    // autoResize != 0: the window fits its contents. Always pair with Donut_ImGuiEnd.
    DONUT_API void Donut_ImGuiBegin(const char* title, bool autoResize)
    {
        ImGui::Begin(title, nullptr, autoResize ? ImGuiWindowFlags_AlwaysAutoResize : 0);
    }

    DONUT_API void Donut_ImGuiEnd()
    {
        ImGui::End();
    }

    DONUT_API void Donut_ImGuiText(const char* text)
    {
        ImGui::TextUnformatted(text);
    }

    DONUT_API void Donut_ImGuiSeparator()
    {
        ImGui::Separator();
    }

    DONUT_API void Donut_ImGuiIndent()
    {
        ImGui::Indent();
    }

    DONUT_API void Donut_ImGuiUnindent()
    {
        ImGui::Unindent();
    }

    DONUT_API void Donut_ImGuiPushItemWidth(double width)
    {
        ImGui::PushItemWidth(float(width));
    }

    DONUT_API void Donut_ImGuiPopItemWidth()
    {
        ImGui::PopItemWidth();
    }

    // Returns the checkbox's new state (value, unless it was clicked).
    DONUT_API bool Donut_ImGuiCheckbox(const char* label, bool value)
    {
        bool checked = value != 0;
        ImGui::Checkbox(label, &checked);
        return checked ? 1 : 0;
    }

    // Returns non-zero if the button was clicked.
    DONUT_API bool Donut_ImGuiButton(const char* label)
    {
        return ImGui::Button(label) ? 1 : 0;
    }

    // A combo box of '|'-separated items; returns the new selection (current, unless changed).
    DONUT_API int Donut_ImGuiCombo(const char* label, int current, const char* items)
    {
        // ImGui wants the items separated by NULs, with an extra NUL at the end.
        std::string zeroSeparated(items);
        for (char& c : zeroSeparated)
            if (c == '|')
                c = '\0';
        zeroSeparated.push_back('\0');

        int selection = current;
        ImGui::Combo(label, &selection, zeroSeparated.c_str());
        return selection;
    }

    // A combo box with custom items: returns non-zero while its list is open; then add
    // Donut_ImGuiSelectable items and call Donut_ImGuiEndCombo.
    DONUT_API bool Donut_ImGuiBeginCombo(const char* label, const char* preview)
    {
        return ImGui::BeginCombo(label, preview) ? 1 : 0;
    }

    // A color editor of 4 floats at values (RGBA, edited as floats), width pixels wide (0 for the
    // default); returns non-zero if they changed.
    DONUT_API bool Donut_ImGuiColorEdit4(const char* label, float* values, double width)
    {
        ImGui::PushItemWidth(float(width));
        const bool changed = ImGui::ColorEdit4(label, values, ImGuiColorEditFlags_Float);
        ImGui::PopItemWidth();
        return changed ? 1 : 0;
    }

    // A color picker of 3 floats (RGB, unbounded: HDR) without previews, as Vulkan-Samples'
    // Drawer::color_op<Pick>; non-zero when changed.
    DONUT_API bool Donut_ImGuiColorPicker3(const char* label, float* values, double width)
    {
        ImGui::PushItemWidth(float(width));
        const bool changed = ImGui::ColorPicker3(label, values, ImGuiColorEditFlags_NoSidePreview
            | ImGuiColorEditFlags_NoSmallPreview | ImGuiColorEditFlags_Float | ImGuiColorEditFlags_HDR);
        ImGui::PopItemWidth();
        return changed ? 1 : 0;
    }

    // Scopes the IDs of the widgets that follow (ones with the same labels apart) until the
    // matching Donut_ImGuiPopID.
    DONUT_API void Donut_ImGuiPushID(int id)
    {
        ImGui::PushID(id);
    }

    DONUT_API void Donut_ImGuiPopID()
    {
        ImGui::PopID();
    }

    // A radio button shown selected when active is non-zero; returns non-zero if it was clicked.
    DONUT_API bool Donut_ImGuiRadioButton(const char* label, bool active)
    {
        return ImGui::RadioButton(label, active != 0) ? 1 : 0;
    }

    // Returns non-zero if the item was clicked.
    DONUT_API bool Donut_ImGuiSelectable(const char* label, bool selected)
    {
        return ImGui::Selectable(label, selected != 0) ? 1 : 0;
    }

    DONUT_API void Donut_ImGuiEndCombo()
    {
        ImGui::EndCombo();
    }

    // Edits 3 floats at values (Ref of a `let` f32 array element) by dragging; returns non-zero
    // if they changed.
    DONUT_API bool Donut_ImGuiDragFloat3(const char* label, float* values, double speed)
    {
        return ImGui::DragFloat3(label, static_cast<float*>(values), float(speed)) ? 1 : 0;
    }

    // Places the next window with its pivot (0..1 of its size; 1, 0 = top right corner) at x, y.
    DONUT_API void Donut_ImGuiSetNextWindowPosPivot(double x, double y, double pivotX, double pivotY)
    {
        ImGui::SetNextWindowPos(ImVec2(float(x), float(y)), 0, ImVec2(float(pivotX), float(pivotY)));
    }

    // A slider; returns the new value (value, unless it was moved).
    DONUT_API double Donut_ImGuiSliderFloat(const char* label, double value, double min, double max)
    {
        float v = float(value);
        ImGui::SliderFloat(label, &v, float(min), float(max));
        return v;
    }

    DONUT_API int Donut_ImGuiSliderInt(const char* label, int value, int min, int max)
    {
        ImGui::SliderInt(label, &value, min, max);
        return value;
    }

    // ImGui::SameLine(offsetFromStartX): the next item on this line, offsetFromStartX pixels from
    // the window's left (0: right after the previous item).
    DONUT_API void Donut_ImGuiSameLineAt(double offsetFromStartX)
    {
        ImGui::SameLine(float(offsetFromStartX));
    }

    // The text color of the items that follow, until Donut_ImGuiPopStyleColor.
    DONUT_API void Donut_ImGuiPushTextColor(double r, double g, double b, double a)
    {
        ImGui::PushStyleColor(ImGuiCol_Text, ImVec4(float(r), float(g), float(b), float(a)));
    }

    DONUT_API void Donut_ImGuiPopStyleColor()
    {
        ImGui::PopStyleColor();
    }

    // A window drawn over the scene at (x, y), width x height: no title bar, background or
    // scrollbars, not movable, ignoring the mouse (an overlay graph). Pair with Donut_ImGuiEnd.
    DONUT_API void Donut_ImGuiBeginOverlay(const char* title, double x, double y, double width, double height)
    {
        ImGui::SetNextWindowPos(ImVec2(float(x), float(y)), ImGuiCond_Always);
        ImGui::SetNextWindowSize(ImVec2(float(width), float(height)), ImGuiCond_Always);
        ImGui::PushStyleColor(ImGuiCol_WindowBg, 0);
        ImGui::PushStyleVar(ImGuiStyleVar_WindowBorderSize, 0.0f);
        ImGui::Begin(title, nullptr, ImGuiWindowFlags_NoMove | ImGuiWindowFlags_NoDecoration | ImGuiWindowFlags_NoInputs);
        ImGui::PopStyleVar();
        ImGui::PopStyleColor();
    }

    // count values (Ref of a `let` f32 array element) as a line graph, starting at valuesOffset
    // (wrapping around), scaleMin at the bottom and scaleMax at the top, width x height pixels;
    // frameBackground 0: without the frame's background.
    DONUT_API void Donut_ImGuiPlotLines(const char* label, const float* values, int count, int valuesOffset, double scaleMin,
        double scaleMax, double width, double height, int frameBackground)
    {
        if (!frameBackground)
            ImGui::PushStyleColor(ImGuiCol_FrameBg, 0);
        ImGui::PlotLines(label, values, count, valuesOffset, nullptr, float(scaleMin), float(scaleMax),
            ImVec2(float(width), float(height)));
        if (!frameBackground)
            ImGui::PopStyleColor();
    }

    // A value edited by dragging (speed per pixel), clamped to min .. max; returns the new value.
    DONUT_API double Donut_ImGuiDragFloat(const char* label, double value, double speed, double min, double max)
    {
        float v = float(value);
        ImGui::DragFloat(label, &v, float(speed), float(min), float(max));
        return v;
    }

    // A number field with - and + buttons that step it by `step`, shown with a printf format
    // ("%.3f"); returns the new value.
    DONUT_API double Donut_ImGuiInputFloat(const char* label, double value, double step, const char* format)
    {
        float v = float(value);
        ImGui::InputFloat(label, &v, float(step), 0.f, format);
        return v;
    }

    // Returns non-zero while the header is expanded (show its contents then).
    DONUT_API bool Donut_ImGuiCollapsingHeader(const char* label)
    {
        return ImGui::CollapsingHeader(label) ? 1 : 0;
    }

    // Same, expanded until the user collapses it.
    DONUT_API bool Donut_ImGuiCollapsingHeaderDefaultOpen(const char* label)
    {
        return ImGui::CollapsingHeader(label, ImGuiTreeNodeFlags_DefaultOpen) ? 1 : 0;
    }

    // The next item goes on the same line as the previous one.
    DONUT_API void Donut_ImGuiSameLine()
    {
        ImGui::SameLine();
    }

    // Ends the line: the next item starts on a new one (after Donut_ImGuiSameLine, an empty line).
    DONUT_API void Donut_ImGuiNewLine()
    {
        ImGui::NewLine();
    }

    // The items until Donut_ImGuiEndDisabled greyed out and not interactive when disabled (ImGui::BeginDisabled;
    // pair with Donut_ImGuiEndDisabled whatever disabled is).
    DONUT_API void Donut_ImGuiBeginDisabled(bool disabled)
    {
        ImGui::BeginDisabled(disabled);
    }

    DONUT_API void Donut_ImGuiEndDisabled()
    {
        ImGui::EndDisabled();
    }

    // Whether ImGui takes the mouse (it's over one of its windows, or dragging an item); false without ImGui.
    DONUT_API bool Donut_ImGuiWantCaptureMouse()
    {
        return ImGui::GetCurrentContext() && ImGui::GetIO().WantCaptureMouse;
    }

    // A scrolling region of width x height pixels (0: the rest of the window); end it with
    // Donut_ImGuiEndChild whatever this returns.
    DONUT_API bool Donut_ImGuiBeginChild(const char* id, double width, double height, bool border)
    {
        return ImGui::BeginChild(id, ImVec2(float(width), float(height)),
            border != 0 ? ImGuiChildFlags_Borders : ImGuiChildFlags_None) ? 1 : 0;
    }

    DONUT_API void Donut_ImGuiEndChild()
    {
        ImGui::EndChild();
    }

    // Inside a combo box: scrolls to the last item when the list opens.
    DONUT_API void Donut_ImGuiSetItemDefaultFocus()
    {
        ImGui::SetItemDefaultFocus();
    }

    // Height of the current font in pixels.
    DONUT_API double Donut_ImGuiGetFontSize()
    {
        return ImGui::GetFontSize();
    }

    // Loads a TrueType font (path relative to the executable's directory) at a size in pixels,
    // for Donut_ImGuiPushFont. Call right after Donut_AddImGuiPass, before the first frame.
    // Returns null if the file can't be read.
    DONUT_API donut::app::RegisteredFont* Donut_ImGuiCreateFont(TsImGuiPass* imguiPass, const char* path, double size)
    {
        donut::vfs::NativeFileSystem fs;
        auto font = imguiPass->CreateFontFromFile(fs, GetExecutablePath().parent_path() / path, float(size));
        // (an unreadable file gives a font the pass doesn't keep: the pointer would dangle)
        if (!font->HasFontData())
            return nullptr;
        return font.get();
    }

    // Draws with a font from Donut_ImGuiCreateFont until Donut_ImGuiPopFont.
    DONUT_API void Donut_ImGuiPushFont(donut::app::RegisteredFont* font)
    {
        ImGui::PushFont(font->GetScaledFont());
    }

    DONUT_API void Donut_ImGuiPopFont()
    {
        ImGui::PopFont();
    }

    // Text at (x, y) in UI coordinates (its top-left corner, or with alignRight its top-right one) in
    // the current font and color (r, g, b, a), on the background draw list: behind the windows, no
    // window needed.
    DONUT_API void Donut_ImGuiDrawText(double x, double y, const char* text, double r, double g, double b, double a, int alignRight)
    {
        ImVec2 position{ float(x), float(y) };
        if (alignRight)
            position.x -= ImGui::CalcTextSize(text).x;
        ImGui::GetBackgroundDrawList()->AddText(ImGui::GetFont(), ImGui::GetFontSize(), position,
            ImGui::GetColorU32(ImVec4(float(r), float(g), float(b), float(a))), text);
    }

    // A filled rectangle from (x0, y0) to (x1, y1) in UI coordinates, behind the windows and over
    // what was drawn behind them before (e.g. a box under Donut_ImGuiDrawText's text).
    DONUT_API void Donut_ImGuiDrawRect(double x0, double y0, double x1, double y1, double r, double g, double b, double a)
    {
        ImGui::GetBackgroundDrawList()->AddRectFilled(ImVec2(float(x0), float(y0)), ImVec2(float(x1), float(y1)),
            ImGui::GetColorU32(ImVec4(float(r), float(g), float(b), float(a))));
    }

    // The width of a line of text in the current font, in UI coordinates.
    DONUT_API double Donut_ImGuiCalcTextWidth(const char* text)
    {
        return ImGui::CalcTextSize(text).x;
    }

    // A borderless window covering the screen, e.g. for a loading message; pair with
    // Donut_ImGuiEndFullScreenWindow.
    DONUT_API void Donut_ImGuiBeginFullScreenWindow(TsImGuiPass* imguiPass)
    {
        imguiPass->BeginFullScreenWindow();
    }

    // Text (may span lines) centered on the screen, inside the full-screen window.
    DONUT_API void Donut_ImGuiDrawScreenCenteredText(TsImGuiPass* imguiPass, const char* text)
    {
        imguiPass->DrawScreenCenteredText(text);
    }

    DONUT_API void Donut_ImGuiEndFullScreenWindow(TsImGuiPass* imguiPass)
    {
        imguiPass->EndFullScreenWindow();
    }

    // Donut's material editor widgets, for a scene material; allowDomainChanges != 0 lets it
    // change the domain (opaque, alpha tested, ...). Returns non-zero if the material changed.
    DONUT_API bool Donut_ImGuiMaterialEditor(donut::engine::Material* material, bool allowDomainChanges)
    {
        return donut::app::MaterialEditor(material, allowDomainChanges != 0) ? 1 : 0;
    }

    // Donut's light editor widgets, for a scene light. Returns non-zero if the light changed.
    DONUT_API bool Donut_ImGuiLightEditor(donut::engine::Light* light)
    {
        return donut::app::LightEditor(*light) ? 1 : 0;
    }

    // The system's open (open != 0) or save file dialog, with '|'-separated filter pairs like
    // "BMP files|*.bmp|All files|*.*". Returns the chosen path, or "" if cancelled; valid until
    // the next call.
    DONUT_API const char* Donut_FileDialog(bool open, const char* filters)
    {
        // Windows wants the pairs separated by NULs, with an extra NUL at the end.
        std::string zeroSeparated(filters);
        for (char& c : zeroSeparated)
            if (c == '|')
                c = '\0';
        zeroSeparated.push_back('\0');
        zeroSeparated.push_back('\0');

        static std::string storage;
        std::string fileName;
        return ReturnString(storage, donut::app::FileDialog(open != 0, zeroSeparated.c_str(), fileName) ? fileName : std::string());
    }

    // --- C++ objects (owned by the app until released or the app is destroyed) -------------

    DONUT_API void Donut_ReleaseObject(App* app, void* object)
    {
        app->objects.erase(object);
    }

    // Loads a scene (glTF or Donut's .scene.json; path relative to the executable's directory,
    // or absolute) on the app's thread pool, then finishes uploading its textures. Returns null
    // (after logging why) on failure.
    DONUT_API donut::engine::Scene* Donut_LoadScene(App* app, const char* path)
    {
        App* a = app;
        return LoadScene(a, path, a->textureCache(), nullptr);
    }

    // Bindless ray tracing: a bindless layout (register spaces added with the two functions
    // below), consumed (freed) by Donut_CreateBindlessLayout.
    DONUT_API nvrhi::BindlessLayoutDesc* Donut_CreateBindlessLayoutDesc(int firstSlot, int maxCapacity, int shaderType)
    {
        auto* desc = new nvrhi::BindlessLayoutDesc();
        desc->visibility = static_cast<nvrhi::ShaderType>(shaderType);
        desc->firstSlot = static_cast<uint32_t>(firstSlot);
        desc->maxCapacity = static_cast<uint32_t>(maxCapacity);
        return desc;
    }

    // ByteAddressBuffer[] in register space `space`.
    DONUT_API void Donut_BindlessLayoutAddRawBuffers(nvrhi::BindlessLayoutDesc* bindlessLayoutDesc, int space)
    {
        bindlessLayoutDesc->registerSpaces.push_back(
            nvrhi::BindingLayoutItem::RawBuffer_SRV(static_cast<uint32_t>(space)));
    }

    // Texture2D[] in register space `space`.
    DONUT_API void Donut_BindlessLayoutAddTextures(nvrhi::BindlessLayoutDesc* bindlessLayoutDesc, int space)
    {
        bindlessLayoutDesc->registerSpaces.push_back(
            nvrhi::BindingLayoutItem::Texture_SRV(static_cast<uint32_t>(space)));
    }

    // RWTexture2D<float4>[] in register space `space`.
    DONUT_API void Donut_BindlessLayoutAddTextureUAVs(nvrhi::BindlessLayoutDesc* bindlessLayoutDesc, int space)
    {
        bindlessLayoutDesc->registerSpaces.push_back(
            nvrhi::BindingLayoutItem::Texture_UAV(static_cast<uint32_t>(space)));
    }

    // Returns null on failure.
    DONUT_API nvrhi::IBindingLayout* Donut_CreateBindlessLayout(App* app, nvrhi::BindlessLayoutDesc* bindlessLayoutDesc)
    {
        std::unique_ptr<nvrhi::BindlessLayoutDesc> desc(bindlessLayoutDesc);
        App* a = app;
        return a->Own(a->device()->createBindlessLayout(*desc));
    }

    // Donut's DescriptorTableManager: a descriptor table of a bindless layout that scenes loaded
    // with Donut_LoadSceneWithDescriptorTable put their buffers and textures in.
    DONUT_API donut::engine::DescriptorTableManager* Donut_CreateDescriptorTableManager(App* app, nvrhi::IBindingLayout* bindlessLayout)
    {
        App* a = app;
        return a->OwnObject(std::make_shared<donut::engine::DescriptorTableManager>(
            a->device(), bindlessLayout));
    }

    // The table itself, to bind next to a binding set; valid as long as the manager.
    DONUT_API nvrhi::IDescriptorTable* Donut_GetDescriptorTable(donut::engine::DescriptorTableManager* descriptorTableManager)
    {
        return descriptorTableManager->GetDescriptorTable();
    }

    // A descriptor table of a bindless layout without a manager: room for `capacity` descriptors
    // in each of its arrays, written slot by slot with Donut_WriteDescriptorTableTexture.
    DONUT_API nvrhi::IDescriptorTable* Donut_CreateDescriptorTable(App* app, nvrhi::IBindingLayout* bindlessLayout, int capacity)
    {
        App* a = app;
        nvrhi::DescriptorTableHandle table = a->device()->createDescriptorTable(bindlessLayout);
        if (!table)
            return nullptr;
        a->device()->resizeDescriptorTable(table, static_cast<uint32_t>(capacity), false);
        return a->Own(table);
    }

    // Writes a texture's descriptor into slot `slot` of a descriptor table's Texture2D array, at
    // once (also into a table bound by command lists still recording or running: the bindless
    // layouts are update-after-bind on Vulkan). 0 if the slot is past the table's capacity.
    DONUT_API int Donut_WriteDescriptorTableTexture(App* app, nvrhi::IDescriptorTable* descriptorTable, int slot, nvrhi::ITexture* texture)
    {
        return app->device()->writeDescriptorTable(descriptorTable,
            nvrhi::BindingSetItem::Texture_SRV(static_cast<uint32_t>(slot), texture)) ? 1 : 0;
    }

    // A C++ std::default_random_engine (std::mt19937 with MSVC's library), for data that samples
    // make with one: the same seed gives the same numbers; a negative seed takes one from
    // std::random_device (different every run).
    DONUT_API RandomEngine* Donut_CreateRandomEngine(App* app, int seed)
    {
        const auto value = seed >= 0 ? static_cast<std::default_random_engine::result_type>(seed)
                                     : static_cast<std::default_random_engine::result_type>(std::random_device()());
        return app->OwnObject(std::make_shared<std::default_random_engine>(value));
    }

    // The C runtime's float trigonometry of (float)x (ports of samples that call it: its results aren't
    // always the correctly rounded ones).
    DONUT_API double Donut_Sinf(double x)
    {
        return std::sin(static_cast<float>(x));
    }

    DONUT_API double Donut_Cosf(double x)
    {
        return std::cos(static_cast<float>(x));
    }

    DONUT_API double Donut_Tanf(double x)
    {
        return std::tan(static_cast<float>(x));
    }

    DONUT_API double Donut_Log2f(double x)
    {
        return std::log2(static_cast<float>(x));
    }

    DONUT_API double Donut_Exp2f(double x)
    {
        return std::exp2(static_cast<float>(x));
    }

    // Same, seeded with all 32 bits of seedBits (unsigned).
    DONUT_API RandomEngine* Donut_CreateRandomEngineFromBits(App* app, int seedBits)
    {
        return app->OwnObject(std::make_shared<std::default_random_engine>(
            static_cast<std::default_random_engine::result_type>(static_cast<uint32_t>(seedBits))));
    }

    // count numbers from one std::normal_distribution<float>(mean, stddev) over the engine, into dst
    // (Ref of a `let` f32 array element): one distribution object, as the samples keep it (MSVC's
    // makes values in pairs and keeps the second).
    DONUT_API void Donut_RandomNormalFloats(RandomEngine* randomEngine, double mean, double stddev, int count, float* dst)
    {
        std::normal_distribution<float> distribution(static_cast<float>(mean), static_cast<float>(stddev));
        auto& engine = *randomEngine;
        for (int i = 0; i < count; i++)
            dst[i] = distribution(engine);
    }

    // The engine's next number from std::uniform_real_distribution<float>(a, b) (a and b rounded to
    // float as the sample's literals are).
    DONUT_API double Donut_RandomUniformFloat(RandomEngine* randomEngine, double a, double b)
    {
        return std::uniform_real_distribution<float>(static_cast<float>(a), static_cast<float>(b))(
            *randomEngine);
    }

    // The engine's next number from std::uniform_int_distribution<int>(a, b) (a fresh distribution
    // object per call, as samples that make one per use).
    DONUT_API int Donut_RandomUniformInt(RandomEngine* randomEngine, int a, int b)
    {
        return std::uniform_int_distribution<int>(a, b)(*randomEngine);
    }

    // The engine's next number from std::uniform_int_distribution<unsigned>(a, b), the bounds and
    // the result as unsigned bits in ints (e.g. a = 0, b = -1 for the whole range).
    DONUT_API int Donut_RandomUniformUInt(RandomEngine* randomEngine, int a, int b)
    {
        return static_cast<int>(std::uniform_int_distribution<unsigned>(static_cast<unsigned>(a), static_cast<unsigned>(b))(*randomEngine));
    }

    // Same as Donut_LoadScene, also registering the scene's vertex / index buffers and textures in
    // a descriptor table (Donut_CreateDescriptorTableManager), where the scene's geometry and
    // material buffers refer to them by index. Returns null (after logging why) on failure.
    DONUT_API donut::engine::Scene* Donut_LoadSceneWithDescriptorTable(App* app, const char* path, donut::engine::DescriptorTableManager* descriptorTableManager)
    {
        App* a = app;
        auto descriptorTable = a->SharedObject<donut::engine::DescriptorTableManager>(descriptorTableManager);
        auto textureCache = std::make_shared<donut::engine::TextureCache>(
            a->device(), std::make_shared<donut::vfs::NativeFileSystem>(), descriptorTable);
        return LoadScene(a, path, textureCache, descriptorTable);
    }

    // Same, leaving the scene's meshes as the file made them, in CPU memory: the caller edits them,
    // then calls scene->FinishedLoading, which uploads them (and drops the CPU copies). The RTXCR
    // example tessellates the hair curves this way (core/rtxcr.cpp).
    DONUT_API donut::engine::Scene* Donut_LoadSceneWithDescriptorTableDeferred(App* app, const char* path, donut::engine::DescriptorTableManager* descriptorTableManager)
    {
        App* a = app;
        auto descriptorTable = a->SharedObject<donut::engine::DescriptorTableManager>(descriptorTableManager);
        auto textureCache = std::make_shared<donut::engine::TextureCache>(
            a->device(), std::make_shared<donut::vfs::NativeFileSystem>(), descriptorTable);
        return LoadScene(a, path, textureCache, descriptorTable, false);
    }

    // Values of `which` for Donut_GetSceneBuffer.
    enum SceneBuffer
    {
        SceneBuffer_Instances = 0,
        SceneBuffer_Geometries = 1,
        SceneBuffer_Materials = 2,
    };

    // A loaded scene's structured buffer of InstanceData, GeometryData or MaterialConstants
    // (donut/shaders/bindless.h, material_cb.h); valid as long as the scene.
    DONUT_API nvrhi::IBuffer* Donut_GetSceneBuffer(donut::engine::Scene* scene, int which)
    {
        auto* s = scene;
        switch (which)
        {
        case SceneBuffer_Instances: return s->GetInstanceBuffer();
        case SceneBuffer_Geometries: return s->GetGeometryBuffer();
        case SceneBuffer_Materials: return s->GetMaterialBuffer();
        default: return nullptr;
        }
    }

    // Geometries of a loaded scene, addressed by globalGeometryIndex (0 .. count - 1), e.g. to
    // lay out one shader table entry per geometry in that order.
    DONUT_API int Donut_GetSceneGeometryCount(donut::engine::Scene* scene)
    {
        int count = 0;
        for (const auto& mesh : scene->GetSceneGraph()->GetMeshes())
            count += static_cast<int>(mesh->geometries.size());
        return count;
    }

    // Buffer<uint> at t<slot>: the geometry's indices (relative to its first vertex).
    DONUT_API void Donut_BindGeometryIndexBuffer(nvrhi::BindingSetDesc* bindingSetDesc, int slot, donut::engine::Scene* scene, int globalGeometryIndex)
    {
        const SceneGeometry g = FindSceneGeometry(scene, globalGeometryIndex);
        bindingSetDesc->addItem(nvrhi::BindingSetItem::TypedBuffer_SRV(
            static_cast<uint32_t>(slot), g.mesh->buffers->indexBuffer, nvrhi::Format::R32_UINT,
            nvrhi::BufferRange((g.mesh->indexOffset + g.geometry->indexOffsetInMesh) * sizeof(uint32_t),
                g.geometry->numIndices * sizeof(uint32_t))));
    }

    // Values of `attribute` for Donut_BindGeometryVertexAttribute, with the buffer element types.
    enum GeometryAttribute
    {
        GeometryAttribute_Position = 0,  // Buffer<float3>
        GeometryAttribute_TexCoord1 = 1, // Buffer<float2>
        GeometryAttribute_Normal = 2,    // Buffer<float4> (RGBA8_SNORM)
        GeometryAttribute_Tangent = 3,   // Buffer<float4> (RGBA8_SNORM)
    };

    // Buffer<...> at t<slot>: one vertex attribute of the geometry's vertices.
    DONUT_API void Donut_BindGeometryVertexAttribute(nvrhi::BindingSetDesc* bindingSetDesc, int slot, donut::engine::Scene* scene, int globalGeometryIndex, int attribute)
    {
        using donut::engine::VertexAttribute;
        VertexAttribute vertexAttribute = VertexAttribute::Position;
        nvrhi::Format format = nvrhi::Format::RGB32_FLOAT;
        uint32_t elementSize = sizeof(dm::float3);
        switch (attribute)
        {
        case GeometryAttribute_TexCoord1:
            vertexAttribute = VertexAttribute::TexCoord1; format = nvrhi::Format::RG32_FLOAT; elementSize = sizeof(dm::float2); break;
        case GeometryAttribute_Normal:
            vertexAttribute = VertexAttribute::Normal; format = nvrhi::Format::RGBA8_SNORM; elementSize = sizeof(uint32_t); break;
        case GeometryAttribute_Tangent:
            vertexAttribute = VertexAttribute::Tangent; format = nvrhi::Format::RGBA8_SNORM; elementSize = sizeof(uint32_t); break;
        default:
            break;
        }

        const SceneGeometry g = FindSceneGeometry(scene, globalGeometryIndex);
        const uint64_t firstVertex = g.mesh->vertexOffset + g.geometry->vertexOffsetInMesh;
        bindingSetDesc->addItem(nvrhi::BindingSetItem::TypedBuffer_SRV(
            static_cast<uint32_t>(slot), g.mesh->buffers->vertexBuffer, format,
            nvrhi::BufferRange(firstVertex * elementSize + g.mesh->buffers->getVertexBufferRange(vertexAttribute).byteOffset,
                g.geometry->numVertices * elementSize)));
    }

    // Values of `which` and `fallback` for Donut_BindGeometryMaterialTexture.
    enum MaterialTexture
    {
        MaterialTexture_BaseOrDiffuse = 0,
        MaterialTexture_MetalRoughOrSpecular = 1,
        MaterialTexture_Normal = 2,
        MaterialTexture_Emissive = 3,
        MaterialTexture_Occlusion = 4,
        MaterialTexture_Transmission = 5,
        MaterialTexture_Opacity = 6,
    };

    enum FallbackTexture
    {
        FallbackTexture_White = 0,
        FallbackTexture_Black = 1,
    };

    // Texture2D at t<slot>: one of the geometry's material textures, or Donut's white or black
    // texture if the material has none.
    DONUT_API void Donut_BindGeometryMaterialTexture(App* app, nvrhi::BindingSetDesc* bindingSetDesc, int slot, donut::engine::Scene* scene, int globalGeometryIndex,
        int which, int fallback)
    {
        const donut::engine::Material& material = *FindSceneGeometry(scene, globalGeometryIndex).geometry->material;
        const std::shared_ptr<donut::engine::LoadedTexture>* textures[] = {
            &material.baseOrDiffuseTexture, &material.metalRoughOrSpecularTexture, &material.normalTexture,
            &material.emissiveTexture, &material.occlusionTexture, &material.transmissionTexture, &material.opacityTexture,
        };
        const std::shared_ptr<donut::engine::LoadedTexture>& texture = *textures[which];

        donut::engine::CommonRenderPasses* passes = app->commonPasses();
        nvrhi::ITexture* bound = texture && texture->texture ? texture->texture.Get()
            : fallback == FallbackTexture_Black ? passes->m_BlackTexture.Get() : passes->m_WhiteTexture.Get();

        bindingSetDesc->addItem(
            nvrhi::BindingSetItem::Texture_SRV(static_cast<uint32_t>(slot), bound));
    }

    // cbuffer at b<slot>: the geometry's MaterialConstants (donut/shaders/material_cb.h).
    DONUT_API void Donut_BindGeometryMaterialConstants(nvrhi::BindingSetDesc* bindingSetDesc, int slot, donut::engine::Scene* scene, int globalGeometryIndex)
    {
        bindingSetDesc->addItem(nvrhi::BindingSetItem::ConstantBuffer(
            static_cast<uint32_t>(slot), FindSceneGeometry(scene, globalGeometryIndex).geometry->material->materialConstants));
    }

    // Like Donut_BuildSceneAccelStructs (opaque triangles; BLASes kept in the meshes), for shader
    // tables with hitGroupStride entries per geometry, laid out by globalGeometryIndex: each
    // instance's hit groups start at its mesh's first geometry index times hitGroupStride.
    DONUT_API SceneAccelStructs* Donut_BuildSceneAccelStructsWithHitGroupStride(App* app, nvrhi::ICommandList* commandList, donut::engine::Scene* scene, int hitGroupStride)
    {
        App* a = app;
        nvrhi::ICommandList* cl = commandList;
        const auto& sceneGraph = scene->GetSceneGraph();

        for (const auto& mesh : sceneGraph->GetMeshes())
        {
            nvrhi::rt::AccelStructDesc blasDesc = GetMeshBlasDesc(*mesh);
            blasDesc.buildFlags = nvrhi::rt::AccelStructBuildFlags::None;
            for (auto& geometryDesc : blasDesc.bottomLevelGeometries)
                geometryDesc.flags = nvrhi::rt::GeometryFlags::Opaque;

            nvrhi::rt::AccelStructHandle blas = a->device()->createAccelStruct(blasDesc);
            nvrhi::utils::BuildBottomLevelAccelStruct(cl, blas, blasDesc);
            mesh->accelStruct = blas;
        }

        auto accelStructs = std::make_shared<SceneAccelStructs>();
        accelStructs->topLevel = BuildSceneTLAS(a->device(), cl, *sceneGraph, static_cast<uint32_t>(hitGroupStride));
        return a->OwnObject(accelStructs);
    }

    // A texture file (relative to the executable's directory) loaded and uploaded (with mipmaps
    // generated if the file has none), and registered in a descriptor table
    // (Donut_CreateDescriptorTableManager) for bindless access. It submits its own command list,
    // so call it while no other command list is open. Returns the texture object, or null (after
    // logging why) on failure.
    DONUT_API donut::engine::LoadedTexture* Donut_LoadBindlessTexture(App* app, donut::engine::DescriptorTableManager* descriptorTableManager, const char* path, int sRGB)
    {
        App* a = app;
        std::shared_ptr<donut::engine::TextureCache>& cache = a->bindlessTextureCaches[descriptorTableManager];
        if (!cache)
            cache = std::make_shared<donut::engine::TextureCache>(a->device(), std::make_shared<donut::vfs::NativeFileSystem>(),
                a->SharedObject<donut::engine::DescriptorTableManager>(descriptorTableManager));

        // Deferred, then finished right away, as the sample does: the upload and mipmap generation
        // run on the cache's own command list. (The common passes are created first: creating them
        // opens a command list of their own.)
        donut::engine::CommonRenderPasses& passes = *a->commonPasses();
        std::shared_ptr<donut::engine::LoadedTexture> texture = cache->LoadTextureFromFileDeferred(
            GetExecutablePath().parent_path() / path, sRGB != 0);
        cache->ProcessRenderingThreadCommands(passes, 0.f);
        cache->LoadingFinished();

        if (!texture || !texture->texture)
            return nullptr;
        return a->OwnObject(texture);
    }

    // Index of a Donut_LoadBindlessTexture texture in its descriptor table (the shaders' array index).
    DONUT_API int Donut_GetTextureDescriptorIndex(donut::engine::LoadedTexture* loadedTexture)
    {
        return loadedTexture->bindlessDescriptor.Get();
    }

    // The texture of a Donut_LoadBindlessTexture texture; valid as long as it.
    DONUT_API nvrhi::ITexture* Donut_GetLoadedTextureTexture(donut::engine::LoadedTexture* loadedTexture)
    {
        return loadedTexture->texture.Get();
    }

    // Loaded scene queries: the number of mesh instances (e.g. to size a TLAS), and a node's
    // world-space position (3 floats into dst; path like "/Emitter"). The latter returns 0 if
    // there's no such node.
    DONUT_API int Donut_GetSceneInstanceCount(donut::engine::Scene* scene)
    {
        return static_cast<int>(scene->GetSceneGraph()->GetMeshInstances().size());
    }

    DONUT_API int Donut_GetSceneNodePosition(donut::engine::Scene* scene, const char* path, float* dst)
    {
        auto node = scene->GetSceneGraph()->FindNode(path);
        if (!node)
            return 0;
        const dm::float3 position = node->GetLocalToWorldTransformFloat().m_translation;
        memcpy(dst, &position, sizeof(position));
        return 1;
    }

    // A mesh of one geometry whose vertices (positions + texture coordinates) and indices are
    // replaced every frame with Donut_UpdateDynamicMesh, e.g. particle billboards; room for
    // maxVertices / maxIndices. Its buffers are registered in a descriptor table (for bindless
    // shaders), its material is alpha-blended, and its BLAS is created (not built) at full size.
    // Add it to a scene with Donut_AttachDynamicMesh.
    DONUT_API DynamicMesh* Donut_CreateDynamicMesh(App* app, donut::engine::DescriptorTableManager* descriptorTableManager, int maxVertices, int maxIndices, const char* name)
    {
        using namespace donut::engine;

        App* a = app;
        nvrhi::IDevice* device = a->device();
        auto descriptorTable = a->SharedObject<DescriptorTableManager>(descriptorTableManager);
        auto dynamicMesh = std::make_shared<DynamicMesh>();

        dynamicMesh->buffers = std::make_shared<BufferGroup>();
        BufferGroup& buffers = *dynamicMesh->buffers;

        auto& positionRange = buffers.getVertexBufferRange(VertexAttribute::Position);
        auto& texcoordRange = buffers.getVertexBufferRange(VertexAttribute::TexCoord1);
        positionRange.byteOffset = 0;
        positionRange.byteSize = uint64_t(maxVertices) * sizeof(dm::float3);
        texcoordRange.byteOffset = positionRange.byteOffset + positionRange.byteSize;
        texcoordRange.byteSize = uint64_t(maxVertices) * sizeof(dm::float2);

        nvrhi::BufferDesc bufferDesc;
        bufferDesc.byteSize = uint64_t(maxIndices) * sizeof(uint32_t);
        bufferDesc.debugName = std::string(name) + " Indices";
        bufferDesc.canHaveRawViews = true;
        bufferDesc.initialState = nvrhi::ResourceStates::ShaderResource | nvrhi::ResourceStates::AccelStructBuildInput;
        bufferDesc.keepInitialState = true;
        bufferDesc.isAccelStructBuildInput = true;
        buffers.indexBuffer = device->createBuffer(bufferDesc);

        bufferDesc.byteSize = texcoordRange.byteOffset + texcoordRange.byteSize;
        bufferDesc.debugName = std::string(name) + " Vertices";
        buffers.vertexBuffer = device->createBuffer(bufferDesc);

        buffers.indexBufferDescriptor = std::make_shared<DescriptorHandle>(
            descriptorTable->CreateDescriptorHandle(nvrhi::BindingSetItem::RawBuffer_SRV(0, buffers.indexBuffer)));
        buffers.vertexBufferDescriptor = std::make_shared<DescriptorHandle>(
            descriptorTable->CreateDescriptorHandle(nvrhi::BindingSetItem::RawBuffer_SRV(0, buffers.vertexBuffer)));

        dynamicMesh->material = std::make_shared<Material>();
        dynamicMesh->material->name = std::string(name) + " Material";
        dynamicMesh->material->domain = MaterialDomain::AlphaBlended;

        dynamicMesh->geometry = std::make_shared<MeshGeometry>();
        dynamicMesh->geometry->material = dynamicMesh->material;
        // Full size, so that the BLAS created below fits every later update.
        dynamicMesh->geometry->numVertices = static_cast<uint32_t>(maxVertices);
        dynamicMesh->geometry->numIndices = static_cast<uint32_t>(maxIndices);
        // The scene sizes its own bookkeeping from these, as for loaded meshes.
        buffers.indexData.resize(maxIndices);
        buffers.positionData.resize(maxVertices);
        buffers.texcoord1Data.resize(maxVertices);

        dynamicMesh->mesh = std::make_shared<MeshInfo>();
        dynamicMesh->mesh->name = name;
        dynamicMesh->mesh->buffers = dynamicMesh->buffers;
        dynamicMesh->mesh->geometries = { dynamicMesh->geometry };
        dynamicMesh->mesh->accelStruct = device->createAccelStruct(GetMeshBlasDesc(*dynamicMesh->mesh, true));

        dynamicMesh->instance = std::make_shared<MeshInstance>(dynamicMesh->mesh);

        return a->OwnObject(dynamicMesh);
    }

    // Adds an instance of a dynamic mesh under a loaded scene's root and updates the scene's
    // buffers for it (waiting for the GPU); do it before creating binding sets of those buffers.
    DONUT_API void Donut_AttachDynamicMesh(App* app, donut::engine::Scene* scene, DynamicMesh* dynamicMesh)
    {
        App* a = app;
        auto* s = scene;
        s->GetSceneGraph()->AttachLeafNode(s->GetSceneGraph()->GetRootNode(), dynamicMesh->instance);

        nvrhi::CommandListHandle commandList = a->device()->createCommandList();
        commandList->open();
        s->Refresh(commandList, a->deviceManager->GetFrameIndex());
        commandList->close();
        a->device()->executeCommandList(commandList);
        WaitForIdleSynchronized(a->device());
    }

    // The dynamic mesh's diffuse texture (a Donut_LoadBindlessTexture one); the scene's material
    // buffer picks it up at the next Donut_RefreshScene.
    DONUT_API void Donut_SetDynamicMeshTexture(App* app, DynamicMesh* dynamicMesh, donut::engine::LoadedTexture* loadedTexture)
    {
        auto* m = dynamicMesh;
        m->material->baseOrDiffuseTexture = app->SharedObject<donut::engine::LoadedTexture>(loadedTexture);
        m->material->dirty = true;
    }

    // Inside a render callback: replaces the dynamic mesh's contents with vertexCount vertices
    // (positions: 3 floats each, texCoords: 2 floats each) and indexCount uint indices (at most the
    // sizes it was created with), and rebuilds its BLAS.
    DONUT_API void Donut_UpdateDynamicMesh(FrameContext* frame, DynamicMesh* dynamicMesh, const float* positions, const float* texCoords, int vertexCount,
        const int* indices, int indexCount)
    {
        using donut::engine::VertexAttribute;

        auto* m = dynamicMesh;
        nvrhi::ICommandList* cl = frame->commandList;
        donut::engine::BufferGroup& buffers = *m->buffers;

        m->geometry->numVertices = static_cast<uint32_t>(vertexCount);
        m->geometry->numIndices = static_cast<uint32_t>(indexCount);

        if (indexCount > 0)
        {
            cl->writeBuffer(buffers.indexBuffer, indices, size_t(indexCount) * sizeof(uint32_t));
            cl->writeBuffer(buffers.vertexBuffer, positions, size_t(vertexCount) * sizeof(dm::float3),
                buffers.getVertexBufferRange(VertexAttribute::Position).byteOffset);
            cl->writeBuffer(buffers.vertexBuffer, texCoords, size_t(vertexCount) * sizeof(dm::float2),
                buffers.getVertexBufferRange(VertexAttribute::TexCoord1).byteOffset);
        }

        nvrhi::utils::BuildBottomLevelAccelStruct(cl, m->mesh->accelStruct, GetMeshBlasDesc(*m->mesh, true));
    }

    // Builds a BLAS (kept in the mesh's accelStruct) for every mesh of a loaded scene that doesn't
    // have one yet (e.g. not dynamic meshes), into an open command list: geometries not in the
    // Opaque material domain are non-opaque, for ray queries to see as candidates.
    DONUT_API void Donut_BuildSceneBLASes(App* app, nvrhi::ICommandList* commandList, donut::engine::Scene* scene)
    {
        App* a = app;
        for (const auto& mesh : scene->GetSceneGraph()->GetMeshes())
        {
            if (mesh->accelStruct)
                continue;

            const nvrhi::rt::AccelStructDesc blasDesc = GetMeshBlasDesc(*mesh, true);
            mesh->accelStruct = a->device()->createAccelStruct(blasDesc);
            nvrhi::utils::BuildBottomLevelAccelStruct(commandList, mesh->accelStruct, blasDesc);
        }
    }

    // A BLAS of one procedural AABB, (-1, -1, -1) .. (1, 1, 1), built into an open command list;
    // instance it scaled and moved (Donut_AddTopLevelASInstance) for intersection-shader or ray
    // query primitives.
    DONUT_API nvrhi::rt::IAccelStruct* Donut_CreateUnitAABBBlas(App* app, nvrhi::ICommandList* commandList, const char* debugName)
    {
        App* a = app;
        nvrhi::ICommandList* cl = commandList;

        nvrhi::BufferDesc aabbBufferDesc;
        aabbBufferDesc.byteSize = sizeof(nvrhi::rt::GeometryAABB);
        aabbBufferDesc.initialState = nvrhi::ResourceStates::CopyDest;
        aabbBufferDesc.keepInitialState = true;
        aabbBufferDesc.isAccelStructBuildInput = true;
        nvrhi::BufferHandle aabbBuffer = a->device()->createBuffer(aabbBufferDesc);

        const nvrhi::rt::GeometryAABB aabb = { -1.f, -1.f, -1.f, 1.f, 1.f, 1.f };
        cl->writeBuffer(aabbBuffer, &aabb, sizeof(aabb));

        nvrhi::rt::AccelStructDesc blasDesc;
        blasDesc.isTopLevel = false;
        blasDesc.debugName = debugName;
        blasDesc.addBottomLevelGeometry(nvrhi::rt::GeometryDesc().setAABBs(
            nvrhi::rt::GeometryAABBs().setBuffer(aabbBuffer).setCount(1)));

        nvrhi::rt::AccelStructHandle blas = a->device()->createAccelStruct(blasDesc);
        nvrhi::utils::BuildBottomLevelAccelStruct(cl, blas, blasDesc);
        return a->Own(blas);
    }

    // A TLAS of up to maxInstances instances, rebuilt from instances added with the functions
    // below by Donut_BuildTopLevelAS. Get the TLAS with Donut_GetSceneTopLevelAS.
    DONUT_API SceneAccelStructs* Donut_CreateTopLevelAS(App* app, int maxInstances)
    {
        App* a = app;
        auto accelStructs = std::make_shared<SceneAccelStructs>();
        nvrhi::rt::AccelStructDesc tlasDesc;
        tlasDesc.isTopLevel = true;
        tlasDesc.topLevelMaxInstances = static_cast<size_t>(maxInstances);
        accelStructs->topLevel = a->device()->createAccelStruct(tlasDesc);
        return a->OwnObject(accelStructs);
    }

    // Same, built with buildFlags (AccelStructBuildFlags bits, e.g. AllowUpdate for
    // Donut_UpdateTopLevelAS, PreferFastBuild).
    DONUT_API SceneAccelStructs* Donut_CreateTopLevelASWithFlags(App* app, int maxInstances, int buildFlags)
    {
        App* a = app;
        auto accelStructs = std::make_shared<SceneAccelStructs>();
        nvrhi::rt::AccelStructDesc tlasDesc;
        tlasDesc.isTopLevel = true;
        tlasDesc.topLevelMaxInstances = static_cast<size_t>(maxInstances);
        tlasDesc.buildFlags = static_cast<nvrhi::rt::AccelStructBuildFlags>(buildFlags);
        tlasDesc.debugName = "TopLevelAS";
        accelStructs->topLevel = a->device()->createAccelStruct(tlasDesc);
        return a->OwnObject(accelStructs);
    }

    // Adds all mesh instances of a loaded scene (instance ID = instance index; meshes' BLASes from
    // Donut_BuildSceneBLASes), with instanceMask, except dynamicMesh's (if not null) with
    // dynamicMeshMask.
    DONUT_API void Donut_AddSceneTopLevelASInstances(SceneAccelStructs* sceneAccelStructs, donut::engine::Scene* scene, int instanceMask,
        DynamicMesh* dynamicMesh, int dynamicMeshMask)
    {
        auto* accelStructs = sceneAccelStructs;
        const donut::engine::MeshInfo* special = dynamicMesh ? dynamicMesh->mesh.get() : nullptr;

        for (const auto& instance : scene->GetSceneGraph()->GetMeshInstances())
        {
            nvrhi::rt::InstanceDesc instanceDesc;
            instanceDesc.bottomLevelAS = instance->GetMesh()->accelStruct;
            instanceDesc.instanceMask = static_cast<uint32_t>(instance->GetMesh().get() == special ? dynamicMeshMask : instanceMask);
            instanceDesc.instanceID = instance->GetInstanceIndex();
            dm::affineToColumnMajor(instance->GetNode()->GetLocalToWorldTransformFloat(), instanceDesc.transform);
            accelStructs->pendingInstances.push_back(instanceDesc);
        }
    }

    // Adds an instance of a BLAS, uniformly scaled by `scale`, then moved to (x, y, z).
    DONUT_API void Donut_AddTopLevelASInstance(SceneAccelStructs* sceneAccelStructs, nvrhi::rt::IAccelStruct* bottomLevelAS, int instanceMask, int instanceID,
        double scale, double x, double y, double z)
    {
        nvrhi::rt::InstanceDesc instanceDesc;
        instanceDesc.bottomLevelAS = bottomLevelAS;
        instanceDesc.instanceMask = static_cast<uint32_t>(instanceMask);
        instanceDesc.instanceID = static_cast<uint32_t>(instanceID);
        const dm::affine3 transform = dm::scaling(dm::float3(float(scale))) * dm::translation(dm::float3(float(x), float(y), float(z)));
        dm::affineToColumnMajor(transform, instanceDesc.transform);
        sceneAccelStructs->pendingInstances.push_back(instanceDesc);
    }

    // Adds an instance of a BLAS with a transform (12 floats: a row-major 3x4 matrix, the
    // translation in the last column, as Vulkan's VkTransformMatrixKHR) and instance flags
    // (nvrhi::rt::InstanceFlags bits, e.g. 1 = no triangle culling).
    DONUT_API void Donut_AddTopLevelASInstanceWithTransform(SceneAccelStructs* sceneAccelStructs, nvrhi::rt::IAccelStruct* bottomLevelAS, int instanceMask, int instanceID,
        int flags, const float* transform)
    {
        nvrhi::rt::InstanceDesc instanceDesc;
        instanceDesc.bottomLevelAS = bottomLevelAS;
        instanceDesc.instanceMask = static_cast<uint32_t>(instanceMask);
        instanceDesc.instanceID = static_cast<uint32_t>(instanceID);
        instanceDesc.flags = static_cast<nvrhi::rt::InstanceFlags>(flags);
        memcpy(instanceDesc.transform, transform, sizeof(instanceDesc.transform));
        sceneAccelStructs->pendingInstances.push_back(instanceDesc);
    }

    // Same, with the instance's hit group index offset (instanceContributionToHitGroupIndex, Vulkan's
    // instanceShaderBindingTableRecordOffset): which of the shader table's hit groups its hits run.
    DONUT_API void Donut_AddTopLevelASInstanceWithHitGroup(SceneAccelStructs* sceneAccelStructs, nvrhi::rt::IAccelStruct* bottomLevelAS, int instanceMask, int instanceID,
        int hitGroupIndex, int flags, const float* transform)
    {
        Donut_AddTopLevelASInstanceWithTransform(sceneAccelStructs, bottomLevelAS, instanceMask, instanceID, flags, transform);
        sceneAccelStructs->pendingInstances.back().instanceContributionToHitGroupIndex =
            static_cast<uint32_t>(hitGroupIndex);
    }

    // An instance whose BLAS address is the 8 bytes at byte addressOffset of `addresses` when the TLAS is built (a
    // cluster BLAS's, which a GPU operation wrote): only for Donut_BuildTopLevelASFromBuffer, which copies them into the
    // instance. `addresses` is held as Donut_HoldTopLevelASBuffer holds. transform and flags as
    // Donut_AddTopLevelASInstanceWithTransform's.
    DONUT_API void Donut_AddTopLevelASInstanceFromAddress(SceneAccelStructs* sceneAccelStructs, nvrhi::IBuffer* addresses, int addressOffset,
        int instanceMask, int instanceID, int flags, const float* transform)
    {
        Donut_AddTopLevelASInstanceWithTransform(sceneAccelStructs, nullptr, instanceMask, instanceID, flags, transform);
        SceneAccelStructs::AddressSource source;
        source.instance = sceneAccelStructs->pendingInstances.size() - 1;
        source.buffer = addresses;
        source.offset = uint64_t(addressOffset);
        sceneAccelStructs->pendingAddressSources.push_back(source);
    }

    // Keeps `buffer` alive for the TLAS's next SceneAccelStructs::kHeldBuilds builds, as the BLASes of its instances:
    // the app may free it at once (a streamed-out chunk's cluster BLAS and CLASes, which TLASes reach by address).
    DONUT_API void Donut_HoldTopLevelASBuffer(SceneAccelStructs* sceneAccelStructs, nvrhi::IBuffer* buffer)
    {
        sceneAccelStructs->pendingHeldBuffers.push_back(buffer);
    }

    // A build's BLASes held for SceneAccelStructs::kHeldBuilds builds (see there), with the buffers to hold.
    static void HoldBuild(SceneAccelStructs* accelStructs)
    {
        SceneAccelStructs::Held build;
        build.blases.reserve(accelStructs->pendingInstances.size());
        for (const nvrhi::rt::InstanceDesc& instance : accelStructs->pendingInstances)
        {
            if (instance.bottomLevelAS)
            {
                build.blases.push_back(instance.bottomLevelAS);
            }
        }
        build.buffers = std::move(accelStructs->pendingHeldBuffers);
        accelStructs->pendingHeldBuffers.clear();
        for (const SceneAccelStructs::AddressSource& source : accelStructs->pendingAddressSources)
        {
            build.buffers.push_back(source.buffer);
        }
        accelStructs->pendingAddressSources.clear();
        accelStructs->held.push_back(std::move(build));
        while (accelStructs->held.size() > SceneAccelStructs::kHeldBuilds)
        {
            accelStructs->held.pop_front();
        }
    }

    // Inside a render callback: builds the TLAS from the instances added since the last build.
    DONUT_API void Donut_BuildTopLevelAS(FrameContext* frame, SceneAccelStructs* sceneAccelStructs)
    {
        auto* accelStructs = sceneAccelStructs;
        nvrhi::ICommandList* cl = frame->commandList;
        // The flags it was created with (NVRHI adds AllowUpdate itself): an update must use the
        // same ones as the build it refits.
        const nvrhi::rt::AccelStructBuildFlags buildFlags = accelStructs->topLevel->getDesc().buildFlags;
        if (!accelStructs->pendingAddressSources.empty())
        {
            donut::log::error("Donut_BuildTopLevelAS: instances from addresses (Donut_AddTopLevelASInstanceFromAddress) need "
                "Donut_BuildTopLevelASFromBuffer; they are left out");
            for (auto it = accelStructs->pendingAddressSources.rbegin(); it != accelStructs->pendingAddressSources.rend(); ++it)
            {
                accelStructs->pendingInstances.erase(accelStructs->pendingInstances.begin() + ptrdiff_t(it->instance));
            }
        }
        cl->beginMarker("TLAS Update");
        cl->buildTopLevelAccelStruct(accelStructs->topLevel, accelStructs->pendingInstances.data(),
            accelStructs->pendingInstances.size(), buildFlags);
        cl->endMarker();
        accelStructs->builtInstanceCount = static_cast<int>(accelStructs->pendingInstances.size());
        HoldBuild(accelStructs);
        accelStructs->pendingInstances.clear();
    }

    // Inside a render callback: builds the TLAS from instanceBuffer (Donut_CreateInstanceBuffer): the
    // instances added since the last build written at its start, then gpuInstances more after them that
    // shaders wrote (inactive ones with a 0 BLAS address). Their BLASes are not held (the app keeps them
    // alive); the added instances' are, as Donut_BuildTopLevelAS's.
    DONUT_API void Donut_BuildTopLevelASFromBuffer(FrameContext* frame, SceneAccelStructs* sceneAccelStructs, nvrhi::IBuffer* instanceBuffer,
        int gpuInstances)
    {
        auto* accelStructs = sceneAccelStructs;
        nvrhi::ICommandList* cl = frame->commandList;
        const std::vector<nvrhi::rt::InstanceDesc>& pending = accelStructs->pendingInstances;
        if (!pending.empty())
        {
            // (the BLAS pointer and its address share a union)
            std::vector<nvrhi::rt::InstanceDesc> written(pending);
            for (nvrhi::rt::InstanceDesc& instance : written)
            {
                nvrhi::rt::IAccelStruct* blas = instance.bottomLevelAS;
                instance.blasDeviceAddress = blas ? blas->getDeviceAddress() : 0;
            }
            cl->writeBuffer(instanceBuffer, written.data(), written.size() * sizeof(nvrhi::rt::InstanceDesc), 0);
            // (the addresses GPU operations wrote: into their instances' BLAS address, after the write, which wrote 0 to the
            // same bytes: copy writes after copy writes get no barrier of NVRHI's, so the buffer passes through CopySource,
            // ordering the write before the copies)
            if (!accelStructs->pendingAddressSources.empty())
            {
                cl->setBufferState(instanceBuffer, nvrhi::ResourceStates::CopySource);
                cl->commitBarriers();
            }
            for (const SceneAccelStructs::AddressSource& source : accelStructs->pendingAddressSources)
            {
                cl->copyBuffer(instanceBuffer, source.instance * sizeof(nvrhi::rt::InstanceDesc)
                    + offsetof(nvrhi::rt::InstanceDesc, blasDeviceAddress), source.buffer, source.offset, sizeof(uint64_t));
            }
        }
        // (the BLASes the added instances read, as built: buildTopLevelAccelStruct puts them in that state itself, the
        // buffer build doesn't, and a BLAS built earlier in this command list needs the barrier)
        for (const nvrhi::rt::InstanceDesc& instance : pending)
        {
            if (instance.bottomLevelAS)
            {
                cl->setAccelStructState(instance.bottomLevelAS, nvrhi::ResourceStates::AccelStructBuildBlas);
            }
        }
        const nvrhi::rt::AccelStructBuildFlags buildFlags = accelStructs->topLevel->getDesc().buildFlags;
        const size_t count = pending.size() + static_cast<size_t>(gpuInstances);
        cl->beginMarker("TLAS Build (instance buffer)");
        cl->buildTopLevelAccelStructFromBuffer(accelStructs->topLevel, instanceBuffer, 0, count, buildFlags);
        cl->endMarker();
        accelStructs->builtInstanceCount = static_cast<int>(count);
        HoldBuild(accelStructs);
        accelStructs->pendingInstances.clear();
    }

    // Inside a render callback: refits the TLAS in place to the instances added since the last
    // build (new transforms, same instance count), instead of building it anew. Needs a TLAS
    // created with AllowUpdate; builds it instead before its first build or when the instance
    // count changed. Returns 1 if it refitted, 0 if it built.
    DONUT_API int Donut_UpdateTopLevelAS(FrameContext* frame, SceneAccelStructs* sceneAccelStructs)
    {
        auto* accelStructs = sceneAccelStructs;
        const nvrhi::rt::AccelStructBuildFlags buildFlags = accelStructs->topLevel->getDesc().buildFlags;
        if ((buildFlags & nvrhi::rt::AccelStructBuildFlags::AllowUpdate) == 0)
        {
            donut::log::error("Donut_UpdateTopLevelAS: the TLAS wasn't created with AllowUpdate; building it instead");
        }
        if ((buildFlags & nvrhi::rt::AccelStructBuildFlags::AllowUpdate) == 0 ||
            accelStructs->builtInstanceCount != static_cast<int>(accelStructs->pendingInstances.size()))
        {
            Donut_BuildTopLevelAS(frame, sceneAccelStructs);
            return 0;
        }

        nvrhi::ICommandList* cl = frame->commandList;
        cl->beginMarker("TLAS Refit");
        cl->buildTopLevelAccelStruct(accelStructs->topLevel, accelStructs->pendingInstances.data(),
            accelStructs->pendingInstances.size(), buildFlags | nvrhi::rt::AccelStructBuildFlags::PerformUpdate);
        cl->endMarker();
        HoldBuild(accelStructs);
        accelStructs->pendingInstances.clear();
        return 1;
    }

    // Scene animations (e.g. glTF skeletal animations), in the scene graph's order.
    DONUT_API int Donut_GetSceneAnimationCount(donut::engine::Scene* scene)
    {
        return static_cast<int>(scene->GetSceneGraph()->GetAnimations().size());
    }

    // In seconds.
    DONUT_API double Donut_GetSceneAnimationDuration(donut::engine::Scene* scene, int index)
    {
        return scene->GetSceneGraph()->GetAnimations()[index]->GetDuration();
    }

    // Poses the animated nodes at `time` seconds into the animation; call Donut_RefreshScene after.
    DONUT_API void Donut_ApplySceneAnimation(donut::engine::Scene* scene, int index, double time)
    {
        (void)scene->GetSceneGraph()->GetAnimations()[index]->Apply(float(time));
    }

    // Inside a render callback: updates the scene graph and its GPU buffers (transforms, skinning)
    // after animations or other changes.
    DONUT_API void Donut_RefreshScene(App* app, FrameContext* frame, donut::engine::Scene* scene)
    {
        scene->Refresh(frame->commandList,
            app->deviceManager->GetFrameIndex());
    }

    // Acceleration structures for an animated scene: builds one BLAS per mesh (kept in the
    // mesh's accelStruct; alpha-tested geometries non-opaque, static ones compacted later) into
    // an open command list, and creates a TLAS for Donut_UpdateSceneAccelStructs to build every
    // frame. Get the TLAS with Donut_GetSceneTopLevelAS.
    DONUT_API SceneAccelStructs* Donut_CreateAnimatedSceneAccelStructs(App* app, nvrhi::ICommandList* commandList, donut::engine::Scene* scene)
    {
        App* a = app;
        nvrhi::ICommandList* cl = commandList;
        const auto& sceneGraph = scene->GetSceneGraph();

        for (const auto& mesh : sceneGraph->GetMeshes())
        {
            if (mesh->isSkinPrototype)
                continue;

            const nvrhi::rt::AccelStructDesc blasDesc = GetMeshBlasDesc(*mesh);
            nvrhi::rt::AccelStructHandle blas = a->device()->createAccelStruct(blasDesc);

            // Skinned meshes are built by Donut_UpdateSceneAccelStructs once they're posed.
            if (!mesh->skinPrototype)
                nvrhi::utils::BuildBottomLevelAccelStruct(cl, blas, blasDesc);

            mesh->accelStruct = blas;
        }

        auto accelStructs = std::make_shared<SceneAccelStructs>();
        nvrhi::rt::AccelStructDesc tlasDesc;
        tlasDesc.isTopLevel = true;
        tlasDesc.topLevelMaxInstances = sceneGraph->GetMeshInstances().size();
        accelStructs->topLevel = a->device()->createAccelStruct(tlasDesc);

        return a->OwnObject(accelStructs);
    }

    // Inside a render callback, after Donut_RefreshScene: rebuilds the BLAS of the skinned mesh
    // instances updated this frame, compacts the static BLASes whose builds have finished, and
    // builds the TLAS from the instances' current transforms (instance IDs = instance indices).
    DONUT_API void Donut_UpdateSceneAccelStructs(App* app, FrameContext* frame, SceneAccelStructs* sceneAccelStructs, donut::engine::Scene* scene)
    {
        nvrhi::ICommandList* cl = frame->commandList;
        const uint32_t frameIndex = app->deviceManager->GetFrameIndex();
        const auto& sceneGraph = scene->GetSceneGraph();

        cl->beginMarker("Skinned BLAS Updates");

        // Transition all the buffers first, so that the BLAS builds can be batched.
        for (const auto& skinnedInstance : sceneGraph->GetSkinnedMeshInstances())
        {
            if (skinnedInstance->GetLastUpdateFrameIndex() < frameIndex)
                continue;

            cl->setAccelStructState(skinnedInstance->GetMesh()->accelStruct, nvrhi::ResourceStates::AccelStructWrite);
            cl->setBufferState(skinnedInstance->GetMesh()->buffers->vertexBuffer, nvrhi::ResourceStates::AccelStructBuildInput);
        }
        cl->commitBarriers();

        for (const auto& skinnedInstance : sceneGraph->GetSkinnedMeshInstances())
        {
            if (skinnedInstance->GetLastUpdateFrameIndex() < frameIndex)
                continue;

            nvrhi::utils::BuildBottomLevelAccelStruct(cl, skinnedInstance->GetMesh()->accelStruct,
                GetMeshBlasDesc(*skinnedInstance->GetMesh()));
        }
        cl->endMarker();

        std::vector<nvrhi::rt::InstanceDesc> instances;
        for (const auto& instance : sceneGraph->GetMeshInstances())
        {
            nvrhi::rt::InstanceDesc instanceDesc;
            instanceDesc.bottomLevelAS = instance->GetMesh()->accelStruct;
            instanceDesc.instanceMask = 1;
            instanceDesc.instanceID = instance->GetInstanceIndex();
            dm::affineToColumnMajor(instance->GetNode()->GetLocalToWorldTransformFloat(), instanceDesc.transform);
            instances.push_back(instanceDesc);
        }

        cl->compactBottomLevelAccelStructs();

        cl->beginMarker("TLAS Update");
        cl->buildTopLevelAccelStruct(sceneAccelStructs->topLevel,
            instances.data(), instances.size());
        cl->endMarker();
    }

    // Donut's forward shading pass; numConstantBufferVersions bounds how many views it can
    // render per frame.
    DONUT_API donut::render::ForwardShadingPass* Donut_CreateForwardShadingPass(App* app, int numConstantBufferVersions)
    {
        App* a = app;
        auto pass = std::make_shared<donut::render::ForwardShadingPass>(a->device(), a->sharedCommonPasses());
        donut::render::ForwardShadingPass::CreateParameters params;
        params.numConstantBufferVersions = static_cast<uint32_t>(numConstantBufferVersions);
        pass->Init(*a->shaderFactory, params);
        return a->OwnObject(pass);
    }

    // Cube map render target of resolution x resolution faces: SRGBA8 color, D32 depth.
    DONUT_API CubemapTarget* Donut_CreateCubemapTarget(App* app, int resolution)
    {
        App* a = app;
        auto target = std::make_shared<CubemapTarget>();

        auto textureDesc = nvrhi::TextureDesc()
            .setDimension(nvrhi::TextureDimension::TextureCube)
            .setArraySize(6)
            .setWidth(static_cast<uint32_t>(resolution))
            .setHeight(static_cast<uint32_t>(resolution))
            .setClearValue(nvrhi::Color(0.f))
            .setIsRenderTarget(true)
            .setKeepInitialState(true);

        target->colorBuffer = a->device()->createTexture(textureDesc
            .setDebugName("ColorBuffer")
            .setFormat(nvrhi::Format::SRGBA8_UNORM)
            .setInitialState(nvrhi::ResourceStates::RenderTarget));

        target->depthBuffer = a->device()->createTexture(textureDesc
            .setDebugName("DepthBuffer")
            .setFormat(nvrhi::Format::D32)
            .setInitialState(nvrhi::ResourceStates::DepthWrite));

        target->view.SetArrayViewports(resolution, 0);

        target->framebuffer = std::make_unique<donut::engine::FramebufferFactory>(a->device());
        target->framebuffer->RenderTargets.push_back(target->colorBuffer);
        target->framebuffer->DepthTarget = target->depthBuffer;
        // The faces' framebuffers, made here: FramebufferFactory caches them in a map it doesn't
        // lock, and Donut_RenderCubemapFaceAsync's tasks render the faces at once, which then only
        // read it. Racing to add them, a task's framebuffer could leak, and with it the textures
        // (the validation layer reported them alive when the device was destroyed, at random).
        for (int face = 0; face < 6; face++)
            target->framebuffer->GetFramebuffer(*target->view.GetChildView(donut::engine::ViewType::PLANAR, face));

        return a->OwnObject(target);
    }

    // The color texture, one array slice per face; valid as long as the target.
    DONUT_API nvrhi::ITexture* Donut_GetCubemapColorTexture(CubemapTarget* cubemapTarget)
    {
        return cubemapTarget->colorBuffer.Get();
    }

    // Places the cube map view at the camera, looking along its axes.
    DONUT_API void Donut_SetCubemapViewFromCamera(CubemapTarget* cubemapTarget, donut::app::BaseCamera* camera, double zNear, double cullDistance)
    {
        auto* target = cubemapTarget;
        target->view.SetTransform(camera->GetWorldToViewMatrix(),
            float(zNear), float(cullDistance));
        target->view.UpdateCache();
    }

    // Command list for recording on another thread and executing later; see Donut_RenderCubemapFaceAsync.
    DONUT_API nvrhi::ICommandList* Donut_CreateDeferredCommandList(App* app)
    {
        App* a = app;
        return a->Own(a->device()->createCommandList(nvrhi::CommandListParameters().setEnableImmediateExecution(false)));
    }

    // Records the scene as seen by one cube map face (0..5) into commandList (opening and closing
    // it), with the forward shading pass and ambient lighting only.
    DONUT_API void Donut_RenderCubemapFace(CubemapTarget* cubemapTarget, int face, nvrhi::ICommandList* commandList, donut::engine::Scene* scene, donut::render::ForwardShadingPass* forwardShadingPass)
    {
        RenderCubemapFace(cubemapTarget, face, commandList,
            scene, forwardShadingPass);
    }

    // Same, as a task on the app's thread pool; call Donut_WaitForTasks before executing the
    // command list. Each concurrent task needs its own command list.
    DONUT_API void Donut_RenderCubemapFaceAsync(App* app, CubemapTarget* cubemapTarget, int face, nvrhi::ICommandList* commandList, donut::engine::Scene* scene, donut::render::ForwardShadingPass* forwardShadingPass)
    {
        auto* target = cubemapTarget;
        auto* cl = commandList;
        auto* sc = scene;
        auto* fwd = forwardShadingPass;
        app->threadPool()->AddTask([=]() { RenderCubemapFace(target, face, cl, sc, fwd); });
    }

    // Indexed draws described up front, for recording into command lists on worker threads, where
    // tslang code mustn't run, or replaying as a whole (as a D3D12 bundle): one pipeline (or one
    // per draw), framebuffer, vertex buffer and R32_UINT index buffer, binding sets shared by every
    // draw, and per draw an optional binding set of its own (after the shared ones) and its index
    // range.
    struct DrawBatch
    {
        nvrhi::GraphicsState state;
        size_t sharedBindingSetCount = 0;
        struct Draw
        {
            nvrhi::GraphicsPipelineHandle pipeline;
            nvrhi::BindingSetHandle bindingSet;
            uint32_t indexCount = 0;
            uint32_t startIndex = 0;
            int32_t baseVertex = 0;
        };
        std::vector<Draw> draws;
    };

    // Records draws first, first + step, ... of a batch into an open command list. Only touches C++
    // objects, so it can run on worker threads.
    void ExecuteDrawBatch(DrawBatch* batch, nvrhi::ICommandList* commandList, int first, int step)
    {
        nvrhi::GraphicsState state = batch->state;
        for (size_t i = size_t(first); i < batch->draws.size(); i += size_t(step))
        {
            const DrawBatch::Draw& draw = batch->draws[i];
            state.pipeline = draw.pipeline ? draw.pipeline.Get() : batch->state.pipeline;
            state.bindings.resize(batch->sharedBindingSetCount);
            if (draw.bindingSet)
                state.bindings.push_back(draw.bindingSet);
            // NVRHI skips the parts of the state that haven't changed since the previous draw.
            commandList->setGraphicsState(state);

            nvrhi::DrawArguments args;
            args.vertexCount = draw.indexCount;
            args.startIndexLocation = draw.startIndex;
            args.startVertexLocation = static_cast<uint32_t>(draw.baseVertex);
            commandList->drawIndexed(args);
        }
    }

    // Same, opening and closing the command list.
    void RecordDrawBatch(DrawBatch* batch, nvrhi::ICommandList* commandList, int first, int step)
    {
        commandList->open();
        ExecuteDrawBatch(batch, commandList, first, step);
        commandList->close();
    }

    DONUT_API DrawBatch* Donut_CreateDrawBatch(App* app, nvrhi::IGraphicsPipeline* pipeline, nvrhi::IFramebuffer* framebuffer,
        nvrhi::IBuffer* vertexBuffer, nvrhi::IBuffer* indexBuffer)
    {
        auto batch = std::make_shared<DrawBatch>();
        batch->state.pipeline = pipeline;
        batch->state.framebuffer = framebuffer;
        batch->state.viewport.addViewportAndScissorRect(framebuffer->getFramebufferInfo().getViewport());
        batch->state.vertexBuffers.push_back({ vertexBuffer, 0, 0 });
        batch->state.indexBuffer = { indexBuffer, nvrhi::Format::R32_UINT, 0 };
        return app->OwnObject(batch);
    }

    // A binding set every draw uses, in the pipeline's binding layout order; add them before the
    // draws' own.
    DONUT_API void Donut_DrawBatchAddBindingSet(DrawBatch* drawBatch, nvrhi::IBindingSet* bindingSet)
    {
        drawBatch->state.bindings.push_back(bindingSet);
        drawBatch->sharedBindingSetCount = drawBatch->state.bindings.size();
    }

    // A draw of indexCount indices from startIndex, offset by baseVertex, with its own binding set
    // (null for none) after the shared ones.
    DONUT_API void Donut_DrawBatchAddDraw(DrawBatch* drawBatch, nvrhi::IBindingSet* bindingSet, int indexCount, int startIndex, int baseVertex)
    {
        DrawBatch::Draw draw;
        draw.bindingSet = bindingSet;
        draw.indexCount = static_cast<uint32_t>(indexCount);
        draw.startIndex = static_cast<uint32_t>(startIndex);
        draw.baseVertex = baseVertex;
        drawBatch->draws.push_back(draw);
    }

    // Same, with a pipeline of its own (for the batch's framebuffer and binding layouts) instead of
    // the batch's.
    DONUT_API void Donut_DrawBatchAddDrawWithPipeline(DrawBatch* drawBatch, nvrhi::IGraphicsPipeline* pipeline, nvrhi::IBindingSet* bindingSet,
        int indexCount, int startIndex, int baseVertex)
    {
        Donut_DrawBatchAddDraw(drawBatch, bindingSet, indexCount, startIndex, baseVertex);
        drawBatch->draws.back().pipeline = pipeline;
    }

    DONUT_API int Donut_GetDrawBatchDrawCount(DrawBatch* drawBatch)
    {
        return int(drawBatch->draws.size());
    }

    // Records all the batch's draws into an open command list (e.g. the frame's), as a D3D12
    // command list executes a bundle.
    DONUT_API void Donut_ExecuteDrawBatch(DrawBatch* drawBatch, nvrhi::ICommandList* commandList)
    {
        ExecuteDrawBatch(drawBatch, commandList, 0, 1);
    }

    // Records the batch's draws first, first + step, ... into commandList (opening and closing it).
    DONUT_API void Donut_RecordDrawBatch(DrawBatch* drawBatch, nvrhi::ICommandList* commandList, int first, int step)
    {
        RecordDrawBatch(drawBatch, commandList, first, step);
    }

    // Same, as a task on the app's thread pool; call Donut_WaitForTasks before executing the
    // command list (Donut_CreateDeferredCommandList). Each concurrent task needs its own command
    // list.
    DONUT_API void Donut_RecordDrawBatchAsync(App* app, DrawBatch* drawBatch, nvrhi::ICommandList* commandList, int first, int step)
    {
        auto* batch = drawBatch;
        auto* cl = commandList;
        app->threadPool()->AddTask([=]() { RecordDrawBatch(batch, cl, first, step); });
    }

    // Blocks until all tasks queued on the app's thread pool have finished.
    DONUT_API void Donut_WaitForTasks(App* app)
    {
        app->threadPool()->WaitForTasks();
    }

    // Donut's first person camera: WASD/arrow keys move, dragging with the left button looks around.
    DONUT_API donut::app::BaseCamera* Donut_CreateFirstPersonCamera(App* app)
    {
        donut::app::BaseCamera* camera = app->OwnObject(std::make_shared<donut::app::FirstPersonCamera>());
        return camera;
    }

    // Donut's third person (orbit) camera around a target: dragging with the left button orbits,
    // the mouse wheel zooms, WASD / arrows move the target.
    DONUT_API donut::app::BaseCamera* Donut_CreateThirdPersonCamera(App* app)
    {
        donut::app::BaseCamera* camera = app->OwnObject(std::make_shared<donut::app::ThirdPersonCamera>());
        return camera;
    }

    DONUT_API void Donut_ThirdPersonCameraSetTarget(donut::app::BaseCamera* camera, double x, double y, double z)
    {
        AsThirdPersonCamera(camera)->SetTargetPosition(dm::float3(float(x), float(y), float(z)));
    }

    DONUT_API void Donut_ThirdPersonCameraSetDistance(donut::app::BaseCamera* camera, double distance)
    {
        AsThirdPersonCamera(camera)->SetDistance(float(distance));
    }

    // In radians.
    DONUT_API void Donut_ThirdPersonCameraSetRotation(donut::app::BaseCamera* camera, double yaw, double pitch)
    {
        AsThirdPersonCamera(camera)->SetRotation(float(yaw), float(pitch));
    }

    // In radians.
    DONUT_API double Donut_ThirdPersonCameraGetYaw(donut::app::BaseCamera* camera)
    {
        return AsThirdPersonCamera(camera)->GetRotationYaw();
    }

    DONUT_API double Donut_ThirdPersonCameraGetPitch(donut::app::BaseCamera* camera)
    {
        return AsThirdPersonCamera(camera)->GetRotationPitch();
    }

    // Orbits cameraTarget from cameraPos. Through LookTo: ThirdPersonCamera::LookAt gets the pitch's
    // sign wrong (it takes the angles of the direction to the target, LookTo of the opposite one).
    DONUT_API void Donut_ThirdPersonCameraLookAt(donut::app::BaseCamera* camera, double posX, double posY, double posZ, double targetX, double targetY, double targetZ)
    {
        const dm::float3 position{ float(posX), float(posY), float(posZ) };
        const dm::float3 direction = dm::float3(float(targetX), float(targetY), float(targetZ)) - position;
        AsThirdPersonCamera(camera)->LookTo(position, direction, dm::length(direction));
    }

    // The camera needs the view it renders (after Donut_SetPlanarView), every frame.
    DONUT_API void Donut_ThirdPersonCameraSetView(donut::app::BaseCamera* camera, donut::engine::IView* view)
    {
        AsThirdPersonCamera(camera)->SetView(*static_cast<donut::engine::PlanarView*>(view));
    }

    // The camera's forward / up direction, as 3 floats into dst.
    DONUT_API void Donut_GetCameraDirection(donut::app::BaseCamera* camera, float* dst)
    {
        memcpy(dst, &camera->GetDir(), sizeof(dm::float3));
    }

    DONUT_API void Donut_GetCameraUp(donut::app::BaseCamera* camera, float* dst)
    {
        memcpy(dst, &camera->GetUp(), sizeof(dm::float3));
    }

    // First person cameras only.
    DONUT_API void Donut_CameraLookAt(donut::app::BaseCamera* camera, double posX, double posY, double posZ, double targetX, double targetY, double targetZ)
    {
        static_cast<donut::app::FirstPersonCamera*>(camera)->LookAt(
            dm::float3(float(posX), float(posY), float(posZ)), dm::float3(float(targetX), float(targetY), float(targetZ)));
    }

    // In units per second.
    DONUT_API void Donut_CameraSetMoveSpeed(donut::app::BaseCamera* camera, double speed)
    {
        camera->SetMoveSpeed(float(speed));
    }

    // Mouse sensitivity, in radians per pixel.
    DONUT_API void Donut_CameraSetRotateSpeed(donut::app::BaseCamera* camera, double speed)
    {
        camera->SetRotateSpeed(float(speed));
    }

    // Forward the pass input callbacks' arguments to these.
    DONUT_API void Donut_CameraKeyboardUpdate(donut::app::BaseCamera* camera, int key, int scancode, int action, int mods)
    {
        camera->KeyboardUpdate(key, scancode, action, mods);
    }

    DONUT_API void Donut_CameraMousePosUpdate(donut::app::BaseCamera* camera, double x, double y)
    {
        camera->MousePosUpdate(x, y);
    }

    DONUT_API void Donut_CameraMouseButtonUpdate(donut::app::BaseCamera* camera, int button, int action, int mods)
    {
        camera->MouseButtonUpdate(button, action, mods);
    }

    DONUT_API void Donut_CameraMouseScrollUpdate(donut::app::BaseCamera* camera, double xOffset, double yOffset)
    {
        camera->MouseScrollUpdate(xOffset, yOffset);
    }

    DONUT_API void Donut_CameraAnimate(donut::app::BaseCamera* camera, double elapsedSeconds)
    {
        camera->Animate(float(elapsedSeconds));
    }

    // Writes the camera's world-to-view matrix to dst: 16 floats, row-major, row-vector convention.
    DONUT_API void Donut_GetCameraWorldToView(donut::app::BaseCamera* camera, float* dst)
    {
        const dm::float4x4 m = dm::affineToHomogeneous(camera->GetWorldToViewMatrix());
        memcpy(dst, &m, sizeof(m));
    }

    // The scene graph of a scene from Donut_LoadScene; valid as long as the scene.
    DONUT_API donut::engine::SceneGraph* Donut_GetSceneGraph(donut::engine::Scene* scene)
    {
        return scene->GetSceneGraph().get();
    }

    DONUT_API donut::engine::SceneGraphNode* Donut_GetRootNode(donut::engine::SceneGraph* sceneGraph)
    {
        return sceneGraph->GetRootNode().get();
    }

    // Builds one bottom-level acceleration structure per mesh of a scene from Donut_LoadScene (its
    // opaque triangles), and a top-level one over its mesh instances, recording the builds into an
    // open command list. Get the top-level one with Donut_GetSceneTopLevelAS.
    DONUT_API SceneAccelStructs* Donut_BuildSceneAccelStructs(App* app, nvrhi::ICommandList* commandList, donut::engine::Scene* scene)
    {
        App* a = app;
        nvrhi::ICommandList* cl = commandList;
        const auto& sceneGraph = scene->GetSceneGraph();
        auto accelStructs = std::make_shared<SceneAccelStructs>();

        for (const auto& mesh : sceneGraph->GetMeshes())
        {
            nvrhi::rt::AccelStructDesc blasDesc;
            blasDesc.isTopLevel = false;

            for (const auto& geometry : mesh->geometries)
            {
                nvrhi::rt::GeometryDesc geometryDesc;
                auto& triangles = geometryDesc.geometryData.triangles;
                triangles.indexBuffer = mesh->buffers->indexBuffer;
                triangles.indexOffset = (mesh->indexOffset + geometry->indexOffsetInMesh) * sizeof(uint32_t);
                triangles.indexFormat = nvrhi::Format::R32_UINT;
                triangles.indexCount = geometry->numIndices;
                triangles.vertexBuffer = mesh->buffers->vertexBuffer;
                triangles.vertexOffset = (mesh->vertexOffset + geometry->vertexOffsetInMesh) * sizeof(dm::float3)
                    + mesh->buffers->getVertexBufferRange(donut::engine::VertexAttribute::Position).byteOffset;
                triangles.vertexFormat = nvrhi::Format::RGB32_FLOAT;
                triangles.vertexStride = sizeof(dm::float3);
                triangles.vertexCount = geometry->numVertices;
                geometryDesc.geometryType = nvrhi::rt::GeometryType::Triangles;
                geometryDesc.flags = nvrhi::rt::GeometryFlags::Opaque;
                blasDesc.bottomLevelGeometries.push_back(geometryDesc);
            }

            nvrhi::rt::AccelStructHandle blas = a->device()->createAccelStruct(blasDesc);
            nvrhi::utils::BuildBottomLevelAccelStruct(cl, blas, blasDesc);
            accelStructs->meshes[mesh] = blas;
        }

        std::vector<nvrhi::rt::InstanceDesc> instances;
        for (const auto& instance : sceneGraph->GetMeshInstances())
        {
            nvrhi::rt::InstanceDesc instanceDesc;
            instanceDesc.bottomLevelAS = accelStructs->meshes[instance->GetMesh()];
            instanceDesc.instanceMask = 1;
            dm::affineToColumnMajor(instance->GetNode()->GetLocalToWorldTransformFloat(), instanceDesc.transform);
            instances.push_back(instanceDesc);
        }

        nvrhi::rt::AccelStructDesc tlasDesc;
        tlasDesc.isTopLevel = true;
        tlasDesc.topLevelMaxInstances = instances.size();
        accelStructs->topLevel = a->device()->createAccelStruct(tlasDesc);
        cl->buildTopLevelAccelStruct(accelStructs->topLevel, instances.data(), instances.size());

        return a->OwnObject(accelStructs);
    }

    // For Donut_BindAccelStruct; valid as long as the acceleration structures.
    DONUT_API nvrhi::rt::IAccelStruct* Donut_GetSceneTopLevelAS(SceneAccelStructs* sceneAccelStructs)
    {
        return sceneAccelStructs->topLevel.Get();
    }

    // --- Scenes built in code ----------------------------------------------------------------

    // Material with a diffuse texture (path relative to the executable's directory, sRGB);
    // records the texture and constant buffer uploads into an open command list. specularGloss
    // != 0 selects the specular-glossiness model. Returns null (after logging why) if the
    // texture can't be loaded.
    DONUT_API donut::engine::Material* Donut_CreateTexturedMaterial(App* app, nvrhi::ICommandList* commandList, const char* name, const char* diffuseTexturePath,
        int specularGloss)
    {
        App* a = app;
        nvrhi::ICommandList* cl = commandList;

        auto material = std::make_shared<donut::engine::Material>();
        material->name = name;
        material->useSpecularGlossModel = specularGloss != 0;
        material->enableBaseOrDiffuseTexture = true;
        material->baseOrDiffuseTexture = a->textureCache()->LoadTextureFromFile(
            GetExecutablePath().parent_path() / diffuseTexturePath, true, nullptr, cl);
        if (!material->baseOrDiffuseTexture || !material->baseOrDiffuseTexture->texture)
            return nullptr;

        nvrhi::BufferDesc bufferDesc;
        bufferDesc.byteSize = sizeof(MaterialConstants);
        bufferDesc.debugName = material->name;
        bufferDesc.isConstantBuffer = true;
        bufferDesc.initialState = nvrhi::ResourceStates::ConstantBuffer;
        bufferDesc.keepInitialState = true;
        material->materialConstants = a->device()->createBuffer(bufferDesc);

        MaterialConstants constants;
        material->FillConstantBuffer(constants);
        cl->writeBuffer(material->materialConstants, &constants, sizeof(constants));

        return a->OwnObject(material);
    }

    // Mesh of one geometry with a material from Donut_CreateTexturedMaterial, and an identity
    // instance transform. Per vertex: a position (3 floats), texture coordinates (2 floats), and
    // a normal and a tangent (uint each, snorm8-packed as by donut::math::vectorToSnorm8); then
    // indexCount uint indices. Records the uploads into an open command list.
    DONUT_API donut::engine::MeshInfo* Donut_CreateMesh(App* app, nvrhi::ICommandList* commandList, const char* name, donut::engine::Material* material,
        const float* positions, const float* texCoords, const int* normals, const int* tangents, int vertexCount,
        const int* indices, int indexCount)
    {
        using namespace donut::engine;

        App* a = app;
        nvrhi::IDevice* device = a->device();
        nvrhi::ICommandList* cl = commandList;

        auto buffers = std::make_shared<BufferGroup>();
        buffers->indexBuffer = CreateGeometryBuffer(device, cl, "IndexBuffer", indices,
            sizeof(uint32_t) * uint64_t(indexCount), false, false);

        const struct { VertexAttribute attribute; const void* data; uint64_t size; } streams[] = {
            { VertexAttribute::Position, positions, sizeof(dm::float3) * uint64_t(vertexCount) },
            { VertexAttribute::TexCoord1, texCoords, sizeof(dm::float2) * uint64_t(vertexCount) },
            { VertexAttribute::Normal, normals, sizeof(uint32_t) * uint64_t(vertexCount) },
            { VertexAttribute::Tangent, tangents, sizeof(uint32_t) * uint64_t(vertexCount) },
        };

        uint64_t vertexBufferSize = 0;
        for (const auto& stream : streams)
        {
            buffers->getVertexBufferRange(stream.attribute).setByteOffset(vertexBufferSize).setByteSize(stream.size);
            vertexBufferSize += stream.size;
        }
        buffers->vertexBuffer = CreateGeometryBuffer(device, cl, "VertexBuffer", nullptr, vertexBufferSize, true, false);

        cl->beginTrackingBufferState(buffers->vertexBuffer, nvrhi::ResourceStates::CopyDest);
        for (const auto& stream : streams)
            cl->writeBuffer(buffers->vertexBuffer, stream.data, stream.size,
                buffers->getVertexBufferRange(stream.attribute).byteOffset);
        cl->setPermanentBufferState(buffers->vertexBuffer, nvrhi::ResourceStates::ShaderResource);

        InstanceData instance{};
        instance.transform = dm::float3x4(transpose(dm::affineToHomogeneous(dm::affine3::identity())));
        instance.prevTransform = instance.transform;
        buffers->instanceBuffer = CreateGeometryBuffer(device, cl, "VertexBufferTransform", &instance,
            sizeof(instance), false, true);

        auto geometry = std::make_shared<MeshGeometry>();
        geometry->material = a->SharedObject<Material>(material);
        geometry->numIndices = static_cast<uint32_t>(indexCount);
        geometry->numVertices = static_cast<uint32_t>(vertexCount);

        dm::box3 bounds = dm::box3::empty();
        const auto* vertexPositions = reinterpret_cast<const dm::float3*>(positions);
        for (int i = 0; i < vertexCount; i++)
            bounds |= vertexPositions[i];

        auto mesh = std::make_shared<MeshInfo>();
        mesh->name = name;
        mesh->buffers = buffers;
        mesh->objectSpaceBounds = bounds;
        mesh->totalIndices = geometry->numIndices;
        mesh->totalVertices = geometry->numVertices;
        mesh->geometries.push_back(geometry);

        return a->OwnObject(mesh);
    }

    // An empty scene graph; add nodes with the functions below.
    DONUT_API donut::engine::SceneGraph* Donut_CreateSceneGraph(App* app)
    {
        return app->OwnObject(std::make_shared<donut::engine::SceneGraph>());
    }

    // Adds a node holding an instance of a mesh from Donut_CreateMesh, under parentNode, or as the
    // root node if parentNode is null. Returns the node, valid as long as the scene graph.
    DONUT_API donut::engine::SceneGraphNode* Donut_AddMeshNode(App* app, donut::engine::SceneGraph* sceneGraph, donut::engine::SceneGraphNode* parentNode, donut::engine::MeshInfo* mesh, const char* name)
    {
        App* a = app;
        auto* graph = sceneGraph;

        auto node = std::make_shared<donut::engine::SceneGraphNode>();
        node->SetLeaf(std::make_shared<donut::engine::MeshInstance>(a->SharedObject<donut::engine::MeshInfo>(mesh)));
        node->SetName(name);

        if (parentNode)
            graph->Attach(parentNode->shared_from_this(), node);
        else
            graph->SetRootNode(node);

        return node.get();
    }

    // Adds a directional light in a new node under parentNode, shining along (dirX, dirY, dirZ);
    // angularSize is in degrees. Returns the light, valid as long as the scene graph; call
    // Donut_RefreshSceneGraph before using it.
    DONUT_API donut::engine::Light* Donut_AddDirectionalLight(donut::engine::SceneGraph* sceneGraph, donut::engine::SceneGraphNode* parentNode, const char* name,
        double dirX, double dirY, double dirZ, double angularSize, double irradiance)
    {
        auto light = std::make_shared<donut::engine::DirectionalLight>();
        sceneGraph->AttachLeafNode(
            parentNode->shared_from_this(), light);

        // After attaching: the direction is stored in the light's node.
        light->SetDirection(dm::double3(dirX, dirY, dirZ));
        light->angularSize = float(angularSize);
        light->irradiance = float(irradiance);
        light->SetName(name);
        return static_cast<donut::engine::Light*>(light.get());
    }

    // sizeof(LightConstants) (donut/shaders/light_cb.h), a multiple of 16.
    DONUT_API int Donut_GetLightConstantsSize()
    {
        return static_cast<int>(sizeof(LightConstants));
    }

    // Writes a light's LightConstants to dst.
    DONUT_API void Donut_FillLightConstants(donut::engine::Light* light, void* dst)
    {
        LightConstants constants = {};
        light->FillLightConstants(constants);
        memcpy(dst, &constants, sizeof(constants));
    }

    // Updates the transforms, bounds and instance indices after nodes were added or changed.
    DONUT_API void Donut_RefreshSceneGraph(App* app, donut::engine::SceneGraph* sceneGraph)
    {
        sceneGraph->Refresh(app->deviceManager->GetFrameIndex());
    }

    // Logs the node tree.
    DONUT_API void Donut_PrintSceneGraph(donut::engine::SceneGraph* sceneGraph)
    {
        donut::engine::PrintSceneGraph(sceneGraph->GetRootNode());
    }

    // --- Deferred shading --------------------------------------------------------------------

    // G-buffer (depth, diffuse, specular, normals, emissive) of width x height pixels, plus an
    // RGBA16_FLOAT texture for the lit result; create a new one when the frame size changes.
    // reverseDepth != 0: depth is cleared to 0, for reverse-Z projections.
    DONUT_API GBufferTargets* Donut_CreateGBufferTargets(App* app, int width, int height, int reverseDepth)
    {
        App* a = app;
        auto targets = std::make_shared<GBufferTargets>();
        targets->Init(a->device(), dm::uint2(uint32_t(width), uint32_t(height)), 1, false, reverseDepth != 0);
        return a->OwnObject(targets);
    }

    // Values of `which` for Donut_GetGBufferTexture.
    enum GBufferTexture
    {
        GBufferTexture_Depth = 0,
        GBufferTexture_Diffuse = 1,
        GBufferTexture_Specular = 2,
        GBufferTexture_Normals = 3,
        GBufferTexture_Emissive = 4,
        GBufferTexture_MotionVectors = 5, // Donut_CreateGBufferTargetsWithMotionVectors' only
    };

    // One of the G-buffer textures, e.g. for binding to a shader that decodes the G-buffer;
    // valid as long as the targets.
    DONUT_API nvrhi::ITexture* Donut_GetGBufferTexture(GBufferTargets* gbufferTargets, int which)
    {
        auto* targets = gbufferTargets;
        switch (which)
        {
        case GBufferTexture_Depth: return targets->Depth.Get();
        case GBufferTexture_Diffuse: return targets->GBufferDiffuse.Get();
        case GBufferTexture_Specular: return targets->GBufferSpecular.Get();
        case GBufferTexture_Normals: return targets->GBufferNormals.Get();
        case GBufferTexture_Emissive: return targets->GBufferEmissive.Get();
        case GBufferTexture_MotionVectors: return targets->MotionVectors.Get();
        default: return nullptr;
        }
    }

    // The lit result, for Donut_BlitTexture; valid as long as the targets.
    DONUT_API nvrhi::ITexture* Donut_GetGBufferShadedColor(GBufferTargets* gbufferTargets)
    {
        return gbufferTargets->ShadedColor.Get();
    }

    // Donut's G-buffer fill pass; its pipelines depend on the targets' formats and sample count.
    DONUT_API donut::render::GBufferFillPass* Donut_CreateGBufferFillPass(App* app)
    {
        App* a = app;
        auto pass = std::make_shared<donut::render::GBufferFillPass>(a->device(), a->sharedCommonPasses());
        pass->Init(*a->shaderFactory, donut::render::GBufferFillPass::CreateParameters());
        return a->OwnObject(pass);
    }

    // Donut's deferred lighting pass (a compute shader reading the G-buffer).
    DONUT_API donut::render::DeferredLightingPass* Donut_CreateDeferredLightingPass(App* app)
    {
        App* a = app;
        auto pass = std::make_shared<donut::render::DeferredLightingPass>(a->device(), a->sharedCommonPasses());
        pass->Init(a->shaderFactory);
        return a->OwnObject(pass);
    }

    // Drops the binding sets the pass cached, and with them their references to G-buffer textures.
    DONUT_API void Donut_ResetDeferredLightingBindingCache(donut::render::DeferredLightingPass* deferredLightingPass)
    {
        deferredLightingPass->ResetBindingCache();
    }

    // A single view (camera) for the passes above.
    DONUT_API donut::engine::IView* Donut_CreatePlanarView(App* app)
    {
        return app->OwnObject(std::make_shared<donut::engine::PlanarView>());
    }

    // Sets the view's world-to-view and projection matrices (16 floats each, row-major, row-vector
    // convention, as donut::math builds them) and its viewport of width x height pixels.
    DONUT_API void Donut_SetPlanarView(donut::engine::IView* view, const float* viewMatrix, const float* projMatrix, int width, int height)
    {
        auto* planarView = static_cast<donut::engine::PlanarView*>(view);
        planarView->SetViewport(nvrhi::Viewport(float(width), float(height)));
        planarView->SetMatrices(dm::homogeneousToAffine(LoadMatrix(static_cast<const float*>(viewMatrix))),
            LoadMatrix(static_cast<const float*>(projMatrix)));
        planarView->UpdateCache();
    }

    // sizeof(PlanarViewConstants) (donut/shaders/view_cb.h), a multiple of 16.
    DONUT_API int Donut_GetPlanarViewConstantsSize()
    {
        return static_cast<int>(sizeof(PlanarViewConstants));
    }

    // Writes the view's PlanarViewConstants (as of its last Donut_SetPlanarView) to dst.
    DONUT_API void Donut_FillPlanarViewConstants(donut::engine::IView* view, void* dst)
    {
        PlanarViewConstants constants = {};
        static_cast<donut::engine::PlanarView*>(view)->FillPlanarViewConstants(constants);
        memcpy(dst, &constants, sizeof(constants));
    }

    // Clears all the G-buffer textures.
    DONUT_API void Donut_ClearGBuffer(FrameContext* frame, GBufferTargets* gbufferTargets)
    {
        gbufferTargets->Clear(frame->commandList);
    }

    // Draws the mesh instance of a node from Donut_AddMeshNode (all its geometries, back faces
    // culled) into the G-buffer, as seen by view.
    DONUT_API void Donut_RenderMeshNodeToGBuffer(FrameContext* frame, donut::render::GBufferFillPass* gbufferFillPass, donut::engine::IView* view, GBufferTargets* gbufferTargets, donut::engine::SceneGraphNode* meshNode)
    {
        auto* node = meshNode;
        auto* instance = dynamic_cast<donut::engine::MeshInstance*>(node->GetLeaf().get());
        if (!instance)
            return;

        const donut::engine::MeshInfo* mesh = instance->GetMesh().get();
        std::vector<donut::render::DrawItem> drawItems;
        for (const auto& geometry : mesh->geometries)
        {
            donut::render::DrawItem& item = drawItems.emplace_back();
            item.instance = instance;
            item.mesh = mesh;
            item.geometry = geometry.get();
            item.material = geometry->material.get();
            item.buffers = mesh->buffers.get();
            item.distanceToCamera = 0;
            item.cullMode = nvrhi::RasterCullMode::Back;
        }

        donut::render::PassthroughDrawStrategy drawStrategy;
        drawStrategy.SetData(drawItems.data(), drawItems.size());

        auto* planarView = static_cast<donut::engine::PlanarView*>(view);
        donut::render::GBufferFillPass::Context context;
        donut::render::RenderView(frame->commandList, planarView, planarView,
            gbufferTargets->GBufferFramebuffer->GetFramebuffer(*planarView),
            drawStrategy, *gbufferFillPass, context, false);
    }

    // Draws the opaque meshes of a scene from Donut_LoadScene into the G-buffer, as seen by view.
    DONUT_API void Donut_RenderSceneToGBuffer(FrameContext* frame, donut::render::GBufferFillPass* gbufferFillPass, donut::engine::IView* view, GBufferTargets* gbufferTargets, donut::engine::Scene* scene)
    {
        auto* planarView = static_cast<donut::engine::PlanarView*>(view);
        donut::render::InstancedOpaqueDrawStrategy drawStrategy;
        donut::render::GBufferFillPass::Context context;
        donut::render::RenderCompositeView(frame->commandList, planarView, planarView,
            *gbufferTargets->GBufferFramebuffer,
            scene->GetSceneGraph()->GetRootNode(),
            drawStrategy, *gbufferFillPass, context);
    }

    // Draws the transparent meshes of a loaded scene with a forward shading pass
    // (Donut_CreateForwardShadingPass) over the targets' shaded color, depth-tested against the
    // G-buffer depth, lit by the scene graph's lights plus a top / bottom ambient term.
    DONUT_API void Donut_RenderSceneTransparentOverGBuffer(FrameContext* frame, donut::render::ForwardShadingPass* forwardShadingPass, donut::engine::IView* view, GBufferTargets* gbufferTargets,
        donut::engine::Scene* scene, double topR, double topG, double topB, double bottomR, double bottomG, double bottomB)
    {
        nvrhi::ICommandList* cl = frame->commandList;
        auto* forwardPass = forwardShadingPass;
        auto* planarView = static_cast<donut::engine::PlanarView*>(view);
        const auto& sceneGraph = scene->GetSceneGraph();

        donut::render::ForwardShadingPass::Context context;
        forwardPass->PrepareLights(context, cl, sceneGraph->GetLights(),
            dm::float3(float(topR), float(topG), float(topB)), dm::float3(float(bottomR), float(bottomG), float(bottomB)), {});

        donut::render::TransparentDrawStrategy transparentStrategy;
        donut::render::RenderCompositeView(cl, planarView, planarView,
            *gbufferTargets->ShadedFramebuffer, sceneGraph->GetRootNode(),
            transparentStrategy, *forwardPass, context);
    }

    // Lights the G-buffer with the scene graph's lights plus a hemispherical ambient term (top
    // and bottom colors), writing the result into the targets' shaded color texture.
    DONUT_API void Donut_RenderDeferredLighting(FrameContext* frame, donut::render::DeferredLightingPass* deferredLightingPass, donut::engine::IView* view, GBufferTargets* gbufferTargets,
        donut::engine::SceneGraph* sceneGraph, double topR, double topG, double topB, double bottomR, double bottomG, double bottomB)
    {
        auto* targets = gbufferTargets;

        donut::render::DeferredLightingPass::Inputs inputs;
        inputs.SetGBuffer(*targets);
        inputs.ambientColorTop = dm::float3(float(topR), float(topG), float(topB));
        inputs.ambientColorBottom = dm::float3(float(bottomR), float(bottomG), float(bottomB));
        inputs.lights = &sceneGraph->GetLights();
        inputs.output = targets->ShadedColor;

        deferredLightingPass->Render(
            frame->commandList, *static_cast<donut::engine::PlanarView*>(view), inputs);
    }

    // Copies a view's viewport, matrices and derived state, e.g. to keep the previous frame's view.
    DONUT_API void Donut_CopyPlanarView(donut::engine::IView* dstView, donut::engine::IView* srcView)
    {
        *static_cast<donut::engine::PlanarView*>(dstView) = *static_cast<donut::engine::PlanarView*>(srcView);
    }

    // --- Forward shading with temporal anti-aliasing ----------------------------------------

    // Targets of width x height pixels: RGBA16_FLOAT HDR color and D24S8 depth (cleared for reverse Z)
    // to render into, RG16_FLOAT motion vectors, and the TAA resolved color and feedback textures.
    // Create new ones when the frame size changes.
    DONUT_API TemporalTargets* Donut_CreateTemporalTargets(App* app, int width, int height)
    {
        App* a = app;
        nvrhi::IDevice* device = a->device();
        auto targets = std::make_shared<TemporalTargets>();

        nvrhi::TextureDesc desc;
        desc.width = static_cast<uint32_t>(width);
        desc.height = static_cast<uint32_t>(height);
        desc.isRenderTarget = true;
        desc.useClearValue = true;
        desc.clearValue = nvrhi::Color(0.f);
        desc.keepInitialState = true;

        desc.isTypeless = true;
        desc.format = nvrhi::Format::D24S8;
        desc.initialState = nvrhi::ResourceStates::DepthWrite;
        desc.debugName = "DepthBuffer";
        targets->depth = device->createTexture(desc);

        desc.isTypeless = false;
        desc.format = nvrhi::Format::RGBA16_FLOAT;
        desc.initialState = nvrhi::ResourceStates::RenderTarget;
        desc.isUAV = true;
        desc.debugName = "HdrColor";
        targets->hdrColor = device->createTexture(desc);
        desc.debugName = "ResolvedColor";
        targets->resolvedColor = device->createTexture(desc);

        desc.format = nvrhi::Format::RGBA16_SNORM;
        desc.debugName = "TemporalFeedback1";
        targets->feedback1 = device->createTexture(desc);
        desc.debugName = "TemporalFeedback2";
        targets->feedback2 = device->createTexture(desc);

        desc.format = nvrhi::Format::RG16_FLOAT;
        desc.debugName = "MotionVectors";
        targets->motionVectors = device->createTexture(desc);

        targets->framebuffer = std::make_shared<donut::engine::FramebufferFactory>(device);
        targets->framebuffer->RenderTargets = { targets->hdrColor };
        targets->framebuffer->DepthTarget = targets->depth;

        return a->OwnObject(targets);
    }

    // Values of `which` for Donut_GetTemporalTargetsTexture.
    enum TemporalTexture
    {
        TemporalTexture_Depth = 0,
        TemporalTexture_HdrColor = 1,
        TemporalTexture_ResolvedColor = 2,
        TemporalTexture_MotionVectors = 3,
    };

    // One of the targets' textures; valid as long as the targets.
    DONUT_API nvrhi::ITexture* Donut_GetTemporalTargetsTexture(TemporalTargets* temporalTargets, int which)
    {
        auto* targets = temporalTargets;
        switch (which)
        {
        case TemporalTexture_Depth: return targets->depth.Get();
        case TemporalTexture_HdrColor: return targets->hdrColor.Get();
        case TemporalTexture_ResolvedColor: return targets->resolvedColor.Get();
        case TemporalTexture_MotionVectors: return targets->motionVectors.Get();
        default: return nullptr;
        }
    }

    // Makes rendering into the targets use a shading rate surface (Donut_CreateShadingRateSurface)
    // whenever the view enables variable rate shading. Call it before the first draw into them.
    DONUT_API void Donut_SetTemporalTargetsShadingRateSurface(TemporalTargets* temporalTargets, nvrhi::ITexture* shadingRateSurface)
    {
        temporalTargets->framebuffer->ShadingRateSurface =
            shadingRateSurface;
    }

    // Clears depth (to 0, for reverse Z) and HDR color.
    DONUT_API void Donut_ClearTemporalTargets(FrameContext* frame, TemporalTargets* temporalTargets)
    {
        auto* targets = temporalTargets;
        nvrhi::ICommandList* cl = frame->commandList;
        cl->clearDepthStencilTexture(targets->depth, nvrhi::AllSubresources, true, 0.f, true, 0);
        cl->clearTextureFloat(targets->hdrColor, nvrhi::AllSubresources, nvrhi::Color(0.f));
    }

    // Draws a loaded scene, opaque then transparent meshes, into the targets' HDR color and depth
    // with a forward shading pass (Donut_CreateForwardShadingPass), lit by the scene graph's
    // lights plus a top / bottom ambient term.
    DONUT_API void Donut_RenderSceneForward(FrameContext* frame, donut::render::ForwardShadingPass* forwardShadingPass, donut::engine::IView* view, TemporalTargets* temporalTargets, donut::engine::Scene* scene,
        double topR, double topG, double topB, double bottomR, double bottomG, double bottomB)
    {
        nvrhi::ICommandList* cl = frame->commandList;
        auto* forwardPass = forwardShadingPass;
        auto* planarView = static_cast<donut::engine::PlanarView*>(view);
        auto* framebuffer = temporalTargets->framebuffer.get();
        const auto& sceneGraph = scene->GetSceneGraph();

        donut::render::ForwardShadingPass::Context context;
        forwardPass->PrepareLights(context, cl, sceneGraph->GetLights(),
            dm::float3(float(topR), float(topG), float(topB)), dm::float3(float(bottomR), float(bottomG), float(bottomB)), {});

        donut::render::InstancedOpaqueDrawStrategy opaqueStrategy;
        donut::render::RenderCompositeView(cl, planarView, planarView, *framebuffer, sceneGraph->GetRootNode(),
            opaqueStrategy, *forwardPass, context);

        donut::render::TransparentDrawStrategy transparentStrategy;
        donut::render::RenderCompositeView(cl, planarView, planarView, *framebuffer, sceneGraph->GetRootNode(),
            transparentStrategy, *forwardPass, context);
    }

    // Donut's TAA pass over the targets (Catmull-Rom filter, motion vectors where the stencil has
    // bit 0 set), for views like `view`; create a new one with new targets.
    DONUT_API donut::render::TemporalAntiAliasingPass* Donut_CreateTemporalAntiAliasingPass(App* app, donut::engine::IView* view, TemporalTargets* temporalTargets)
    {
        App* a = app;
        auto* targets = temporalTargets;

        donut::render::TemporalAntiAliasingPass::CreateParameters params;
        params.sourceDepth = targets->depth;
        params.motionVectors = targets->motionVectors;
        params.unresolvedColor = targets->hdrColor;
        params.resolvedColor = targets->resolvedColor;
        params.feedback1 = targets->feedback1;
        params.feedback2 = targets->feedback2;
        params.motionVectorStencilMask = 0x01;
        params.useCatmullRomFilter = true;

        return a->OwnObject(std::make_shared<donut::render::TemporalAntiAliasingPass>(a->device(), a->shaderFactory,
            a->sharedCommonPasses(), *static_cast<donut::engine::PlanarView*>(view), params));
    }

    // Writes the targets' motion vectors, from the camera's movement between the two views.
    DONUT_API void Donut_RenderMotionVectors(FrameContext* frame, donut::render::TemporalAntiAliasingPass* temporalAntiAliasingPass, donut::engine::IView* view, donut::engine::IView* previousView)
    {
        temporalAntiAliasingPass->RenderMotionVectors(
            frame->commandList, *static_cast<donut::engine::PlanarView*>(view),
            *static_cast<donut::engine::PlanarView*>(previousView));
    }

    // Resolves the HDR color into the resolved color with default TAA parameters;
    // feedbackIsValid == 0 on the first frame, when there's no history yet.
    DONUT_API void Donut_TemporalResolve(FrameContext* frame, donut::render::TemporalAntiAliasingPass* temporalAntiAliasingPass, donut::engine::IView* view, int feedbackIsValid)
    {
        auto* planarView = static_cast<donut::engine::PlanarView*>(view);
        temporalAntiAliasingPass->TemporalResolve(
            frame->commandList, donut::render::TemporalAntiAliasingParameters(), feedbackIsValid != 0,
            *planarView, *planarView);
    }

    // --- Variable rate shading ----------------------------------------------------------------

    // Pixels per shading rate surface texel in each dimension, as NVRHI reports it (0 without
    // nvrhi::Feature::VariableRateShading).
    DONUT_API int Donut_GetShadingRateTileSize(App* app)
    {
        nvrhi::VariableRateShadingFeatureInfo info = {};
        app->device()->queryFeatureSupport(nvrhi::Feature::VariableRateShading, &info, sizeof(info));
        return static_cast<int>(info.shadingRateImageTileSize);
    }

    // Same, straight from D3D12 (D3D12_FEATURE_D3D12_OPTIONS6); 0 on other graphics APIs.
    DONUT_API int Donut_GetD3D12ShadingRateTileSize(App* app)
    {
#if DONUT_WITH_DX12
        nvrhi::IDevice* device = app->device();
        if (device->getGraphicsAPI() == nvrhi::GraphicsAPI::D3D12)
        {
            D3D12_FEATURE_DATA_D3D12_OPTIONS6 options = {};
            ID3D12Device* d3dDevice = device->getNativeObject(nvrhi::ObjectTypes::D3D12_Device);
            if (SUCCEEDED(d3dDevice->CheckFeatureSupport(D3D12_FEATURE_D3D12_OPTIONS6, &options, sizeof(options))))
                return static_cast<int>(options.ShadingRateImageTileSize);
        }
#endif
        return 0;
    }

    // The fragment sizes (shading rates) the device has, as width, height pairs into dst (Ref of a
    // `let` int array of 2 x 16), in Vulkan's order: largest first (vkGetPhysicalDeviceFragmentShadingRatesKHR;
    // on D3D12 the rates of its tier: 2x4, 4x2 and 4x4 with AdditionalShadingRatesSupported). Returns
    // their count, 0 without variable rate shading.
    DONUT_API int Donut_GetFragmentShadingRates(App* app, int* dst)
    {
        App* a = app;
        nvrhi::IDevice* device = a->device();
        if (!device->queryFeatureSupport(nvrhi::Feature::VariableRateShading))
            return 0;
        int count = 0;
#if DONUT_WITH_VULKAN
        if (device->getGraphicsAPI() == nvrhi::GraphicsAPI::VULKAN)
        {
            const vk::PhysicalDevice physicalDevice = DeviceManagerVKAccess::PhysicalDevice(
                static_cast<DeviceManager_VK*>(a->deviceManager.get()));
            const auto rates = physicalDevice.getFragmentShadingRatesKHR();
            for (const vk::PhysicalDeviceFragmentShadingRateKHR& rate : rates)
            {
                if (count == 16)
                    break;
                dst[count * 2] = static_cast<int>(rate.fragmentSize.width);
                dst[count * 2 + 1] = static_cast<int>(rate.fragmentSize.height);
                count++;
            }
            return count;
        }
#endif
#if DONUT_WITH_DX12
        if (device->getGraphicsAPI() == nvrhi::GraphicsAPI::D3D12)
        {
            D3D12_FEATURE_DATA_D3D12_OPTIONS6 options = {};
            ID3D12Device* d3dDevice = device->getNativeObject(nvrhi::ObjectTypes::D3D12_Device);
            if (FAILED(d3dDevice->CheckFeatureSupport(D3D12_FEATURE_D3D12_OPTIONS6, &options, sizeof(options))))
                return 0;
            const int additional[] = { 4, 4, 4, 2, 2, 4 };
            const int base[] = { 2, 2, 2, 1, 1, 2, 1, 1 };
            if (options.AdditionalShadingRatesSupported)
            {
                for (int i = 0; i < 6; i++)
                    dst[count * 2 + i] = additional[i];
                count += 3;
            }
            for (int i = 0; i < 8; i++)
                dst[count * 2 + i] = base[i];
            count += 4;
            return count;
        }
#endif
        (void)dst;
        return 0;
    }

    // Variable rate shading in a graphics pipeline (Feature::VariableRateShading): its draws take
    // their shading rate from the draw state (Donut_DrawSetVariableRateShading), combined with a
    // framebuffer's shading rate surface.
    DONUT_API void Donut_GraphicsPipelineSetVariableRateShading(PipelineDesc* graphicsPipelineDesc, bool enabled)
    {
        graphicsPipelineDesc->shadingRateState.setEnabled(enabled != 0);
    }

    // The draw state's shading rate (after Donut_BeginDraw*; its pipeline needs
    // Donut_GraphicsPipelineSetVariableRateShading): the per-draw rate (an nvrhi::VariableShadingRate),
    // combined with the primitives' rate by primitiveCombiner, then with the framebuffer's shading
    // rate surface by imageCombiner (nvrhi::ShadingRateCombiner values: Passthrough keeps the rate so
    // far, Override takes the new one).
    // The depth bounds of the draw (after Donut_BeginDraw) for a pipeline with the depth bounds test:
    // depth target values from minDepth to maxDepth pass (0 to 1 by default).
    DONUT_API void Donut_DrawSetDepthBounds(FrameContext* frame, double minDepth, double maxDepth)
    {
        frame->draw.setDepthBounds(float(minDepth), float(maxDepth));
    }

    DONUT_API void Donut_DrawSetVariableRateShading(FrameContext* frame, bool enabled, int shadingRate, int primitiveCombiner,
        int imageCombiner)
    {
        frame->draw.shadingRateState = nvrhi::VariableRateShadingState()
            .setEnabled(enabled != 0)
            .setShadingRate(static_cast<nvrhi::VariableShadingRate>(shadingRate))
            .setPipelinePrimitiveCombiner(static_cast<nvrhi::ShadingRateCombiner>(primitiveCombiner))
            .setImageCombiner(static_cast<nvrhi::ShadingRateCombiner>(imageCombiner));
    }

    // Framebuffer of one or two color targets (colorTexture1 null for one) and a depth buffer (null
    // for none) whose draws can take their shading rates from shadingRateSurface
    // (Donut_CreateShadingRateSurface, a texel per Donut_GetShadingRateTileSize square of pixels).
    // Returns null on failure.
    DONUT_API nvrhi::IFramebuffer* Donut_CreateFramebufferWithShadingRate(App* app, nvrhi::ITexture* colorTexture0, nvrhi::ITexture* colorTexture1, nvrhi::ITexture* depthTexture,
        nvrhi::ITexture* shadingRateSurface)
    {
        auto desc = nvrhi::FramebufferDesc().addColorAttachment(colorTexture0);
        if (colorTexture1)
            desc.addColorAttachment(colorTexture1);
        if (depthTexture)
            desc.setDepthAttachment(depthTexture);
        if (shadingRateSurface)
            desc.setShadingRateAttachment(shadingRateSurface);

        App* a = app;
        return a->Own(a->device()->createFramebuffer(desc));
    }

    // R8_UINT shading rate surface of width x height tiles, written by compute shaders as
    // RWTexture2D<uint> (D3D12_SHADING_RATE values). Returns null on failure.
    DONUT_API nvrhi::ITexture* Donut_CreateShadingRateSurface(App* app, int width, int height)
    {
        nvrhi::TextureDesc desc;
        desc.debugName = "ShadingRateTexture";
        desc.width = static_cast<uint32_t>(width);
        desc.height = static_cast<uint32_t>(height);
        desc.dimension = nvrhi::TextureDimension::Texture2D;
        desc.keepInitialState = true;
        desc.isUAV = true;
        desc.isShadingRateSurface = true;
        desc.initialState = nvrhi::ResourceStates::UnorderedAccess;
        desc.format = nvrhi::Format::R8_UINT;

        App* a = app;
        return a->Own(a->device()->createTexture(desc));
    }

    // enabled != 0: draws with the view use its framebuffer's shading rate surface alone (1x1
    // per-draw rate, the surface overriding it); 0: full rate.
    DONUT_API void Donut_SetViewVariableRateShading(donut::engine::IView* view, bool enabled)
    {
        static_cast<donut::engine::PlanarView*>(view)->SetVariableRateShadingState(enabled
            ? nvrhi::VariableRateShadingState().setEnabled(true).setShadingRate(nvrhi::VariableShadingRate::e1x1)
                .setImageCombiner(nvrhi::ShadingRateCombiner::Override)
            : nvrhi::VariableRateShadingState().setEnabled(false));
    }

    // The same through the D3D12 API directly (D3D12 only), bypassing NVRHI: transitions the
    // surface to D3D12_RESOURCE_STATE_SHADING_RATE_SOURCE and binds it, with every combiner at
    // MAX and a 1x1 per-draw rate. Use it instead of Donut_SetTemporalTargetsShadingRateSurface
    // and Donut_SetViewVariableRateShading, and pair it with Donut_EndD3D12ShadingRateImage.
    DONUT_API void Donut_BeginD3D12ShadingRateImage(FrameContext* frame, nvrhi::ITexture* shadingRateSurface)
    {
#if DONUT_WITH_DX12
        ID3D12GraphicsCommandList* d3dCommandList = frame->commandList->getNativeObject(
            nvrhi::ObjectTypes::D3D12_GraphicsCommandList);
        ID3D12GraphicsCommandList5* vrsCommandList = nullptr;
        if (!d3dCommandList || FAILED(d3dCommandList->QueryInterface(IID_PPV_ARGS(&vrsCommandList))))
            return;
        ID3D12Resource* vrsResource = shadingRateSurface->getNativeObject(
            nvrhi::ObjectTypes::D3D12_Resource);

        D3D12_RESOURCE_BARRIER barrier = {};
        barrier.Type = D3D12_RESOURCE_BARRIER_TYPE_TRANSITION;
        barrier.Transition.pResource = vrsResource;
        barrier.Transition.Subresource = 0;
        barrier.Transition.StateBefore = D3D12_RESOURCE_STATE_UNORDERED_ACCESS;
        barrier.Transition.StateAfter = D3D12_RESOURCE_STATE_SHADING_RATE_SOURCE;
        vrsCommandList->ResourceBarrier(1, &barrier);

        vrsCommandList->RSSetShadingRateImage(vrsResource);
        D3D12_SHADING_RATE_COMBINER combiners[D3D12_RS_SET_SHADING_RATE_COMBINER_COUNT];
        for (auto& combiner : combiners)
            combiner = D3D12_SHADING_RATE_COMBINER_MAX;
        vrsCommandList->RSSetShadingRate(D3D12_SHADING_RATE_1X1, combiners);
        vrsCommandList->Release();
#endif
    }

    // Undoes Donut_BeginD3D12ShadingRateImage: full rate, no surface, surface back to UAV state.
    DONUT_API void Donut_EndD3D12ShadingRateImage(FrameContext* frame, nvrhi::ITexture* shadingRateSurface)
    {
#if DONUT_WITH_DX12
        ID3D12GraphicsCommandList* d3dCommandList = frame->commandList->getNativeObject(
            nvrhi::ObjectTypes::D3D12_GraphicsCommandList);
        ID3D12GraphicsCommandList5* vrsCommandList = nullptr;
        if (!d3dCommandList || FAILED(d3dCommandList->QueryInterface(IID_PPV_ARGS(&vrsCommandList))))
            return;
        ID3D12Resource* vrsResource = shadingRateSurface->getNativeObject(
            nvrhi::ObjectTypes::D3D12_Resource);

        D3D12_RESOURCE_BARRIER barrier = {};
        barrier.Type = D3D12_RESOURCE_BARRIER_TYPE_TRANSITION;
        barrier.Transition.pResource = vrsResource;
        barrier.Transition.Subresource = 0;
        barrier.Transition.StateBefore = D3D12_RESOURCE_STATE_SHADING_RATE_SOURCE;
        barrier.Transition.StateAfter = D3D12_RESOURCE_STATE_UNORDERED_ACCESS;
        vrsCommandList->ResourceBarrier(1, &barrier);

        vrsCommandList->RSSetShadingRate(D3D12_SHADING_RATE_1X1, nullptr);
        vrsCommandList->RSSetShadingRateImage(nullptr);
        vrsCommandList->Release();
#endif
    }

    // --- D3D12 work graphs (through the D3D12 API directly; NVRHI has no work graphs) -------
    //
    // They need a D3D12 runtime from Agility SDK 1.613 or later, so an executable using them must
    // export D3D12SDKVersion and D3D12SDKPath (d3d12_agility_sdk.cpp in CMakeLists.txt).

    // The device's D3D12_WORK_GRAPHS_TIER (D3D12_FEATURE_D3D12_OPTIONS21): 0 when work graphs are
    // unsupported, 10 for tier 1.0, 11 for tier 1.1. Also 0 on other graphics APIs.
    DONUT_API int Donut_GetD3D12WorkGraphsTier(App* app)
    {
#if DONUT_WITH_DX12
        nvrhi::IDevice* device = app->device();
        if (device->getGraphicsAPI() == nvrhi::GraphicsAPI::D3D12)
        {
            D3D12_FEATURE_DATA_D3D12_OPTIONS21 options = {};
            ID3D12Device* d3dDevice = device->getNativeObject(nvrhi::ObjectTypes::D3D12_Device);
            if (SUCCEEDED(d3dDevice->CheckFeatureSupport(D3D12_FEATURE_D3D12_OPTIONS21, &options, sizeof(options))))
                return static_cast<int>(options.WorkGraphsTier);
        }
#endif
        return 0;
    }

    // A work graph program named programName holding all the nodes of a shader library
    // (Donut_CreateShaderLibrary, compiled for lib_6_8), with the root signature of computePipeline
    // (whose binding layout the nodes' registers must match), and the [NodeDispatchGrid] of its
    // broadcasting entry node entryNodeName overridden with gridX x gridY x gridZ. Creates its
    // backing memory too. Release it with Donut_ReleaseObject. Returns null (after logging why) on
    // failure.
    DONUT_API D3D12WorkGraph* Donut_CreateD3D12WorkGraph(App* app, nvrhi::IShaderLibrary* shaderLibrary, nvrhi::IComputePipeline* computePipeline, const char* programName,
        const char* entryNodeName, int gridX, int gridY, int gridZ)
    {
#if DONUT_WITH_DX12
        App* a = app;
        nvrhi::IDevice* device = a->device();
        if (device->getGraphicsAPI() != nvrhi::GraphicsAPI::D3D12)
        {
            donut::log::error("Work graphs need D3D12");
            return nullptr;
        }

        ID3D12Device* d3dDevice = device->getNativeObject(nvrhi::ObjectTypes::D3D12_Device);
        Microsoft::WRL::ComPtr<ID3D12Device5> device5;
        if (FAILED(d3dDevice->QueryInterface(IID_PPV_ARGS(&device5))))
        {
            donut::log::error("Could not access the D3D12 device interface for work graphs");
            return nullptr;
        }

        const std::wstring program = Widen(programName);
        const std::wstring entryNode = Widen(entryNodeName);
        D3D12_SHADER_BYTECODE libraryCode = {};
        shaderLibrary->getBytecode(&libraryCode.pShaderBytecode, &libraryCode.BytecodeLength);
        ID3D12RootSignature* rootSignature = computePipeline->getNativeObject(
            nvrhi::ObjectTypes::D3D12_RootSignature);

        // The state object: the library, the graph (every node in the library), and the root
        // signature shared with the other shaders.
        CD3DX12_STATE_OBJECT_DESC stateObjectDesc(D3D12_STATE_OBJECT_TYPE_EXECUTABLE);
        auto* library = stateObjectDesc.CreateSubobject<CD3DX12_DXIL_LIBRARY_SUBOBJECT>();
        library->SetDXILLibrary(&libraryCode);
        auto* graph = stateObjectDesc.CreateSubobject<CD3DX12_WORK_GRAPH_SUBOBJECT>();
        graph->SetProgramName(program.c_str());
        graph->IncludeAllAvailableNodes();
        auto* globalRootSignature = stateObjectDesc.CreateSubobject<CD3DX12_GLOBAL_ROOT_SIGNATURE_SUBOBJECT>();
        globalRootSignature->SetRootSignature(rootSignature);
        // Overriding the grid size in the state object costs nothing at launch, unlike a
        // SV_DispatchGrid in the entry record.
        auto* entryOverrides = graph->CreateBroadcastingLaunchNodeOverrides(entryNode.c_str());
        entryOverrides->DispatchGrid(static_cast<UINT>(gridX), static_cast<UINT>(gridY), static_cast<UINT>(gridZ));

        auto workGraph = std::make_shared<D3D12WorkGraph>();
        if (FAILED(device5->CreateStateObject(stateObjectDesc, IID_PPV_ARGS(&workGraph->stateObject))))
        {
            donut::log::error("Cannot create the work graph state object for %s", programName);
            return nullptr;
        }

        Microsoft::WRL::ComPtr<ID3D12StateObjectProperties1> properties;
        Microsoft::WRL::ComPtr<ID3D12WorkGraphProperties> graphProperties;
        if (FAILED(workGraph->stateObject.As(&properties)) || FAILED(workGraph->stateObject.As(&graphProperties)))
        {
            donut::log::error("Cannot query the work graph properties of %s", programName);
            return nullptr;
        }
        workGraph->programIdentifier = properties->GetProgramIdentifier(program.c_str());

        // Backing memory of the largest size the graph asks for, the fastest.
        D3D12_WORK_GRAPH_MEMORY_REQUIREMENTS memoryRequirements = {};
        graphProperties->GetWorkGraphMemoryRequirements(graphProperties->GetWorkGraphIndex(program.c_str()), &memoryRequirements);
        if (memoryRequirements.MaxSizeInBytes > 0)
        {
            workGraph->backingMemory = device->createBuffer(nvrhi::BufferDesc()
                .setByteSize(memoryRequirements.MaxSizeInBytes)
                .setCanHaveUAVs(true)
                .setDebugName("WorkGraphBackingMemory")
                .setInitialState(nvrhi::ResourceStates::UnorderedAccess)
                .setKeepInitialState(true));
            if (!workGraph->backingMemory)
                return nullptr;
        }

        return a->OwnObject(workGraph);
#else
        donut::log::error("Work graphs need D3D12");
        return nullptr;
#endif
    }

    // Launches a work graph (Donut_CreateD3D12WorkGraph) with one empty input record for its entry
    // node, with bindingSet and byteSize bytes of push constants from data as its root arguments.
    // computePipeline, one with the graph's root signature, only serves to set those through NVRHI;
    // record no more dispatches with it after the graph in the command list (NVRHI believes it is
    // still bound). initializeBackingMemory: non-zero the first time the graph's backing memory is
    // used, or after another graph used it.
    DONUT_API void Donut_DispatchD3D12WorkGraph(nvrhi::ICommandList* commandList, D3D12WorkGraph* workGraph, nvrhi::IComputePipeline* computePipeline, nvrhi::IBindingSet* bindingSet,
        const void* data, int byteSize, int initializeBackingMemory)
    {
#if DONUT_WITH_DX12
        const auto* graph = workGraph;
        nvrhi::ICommandList* cl = commandList;

        // Bindings (and the barriers they need) through NVRHI.
        cl->setComputeState(nvrhi::ComputeState()
            .setPipeline(computePipeline)
            .addBindingSet(bindingSet));
        if (byteSize > 0)
            cl->setPushConstants(data, static_cast<size_t>(byteSize));

        ID3D12GraphicsCommandList* d3dCommandList = cl->getNativeObject(nvrhi::ObjectTypes::D3D12_GraphicsCommandList);
        Microsoft::WRL::ComPtr<ID3D12GraphicsCommandList10> graphCommandList;
        if (!d3dCommandList || FAILED(d3dCommandList->QueryInterface(IID_PPV_ARGS(&graphCommandList))))
            return;

        D3D12_SET_PROGRAM_DESC setProgram = {};
        setProgram.Type = D3D12_PROGRAM_TYPE_WORK_GRAPH;
        setProgram.WorkGraph.ProgramIdentifier = graph->programIdentifier;
        setProgram.WorkGraph.Flags = initializeBackingMemory ? D3D12_SET_WORK_GRAPH_FLAG_INITIALIZE : D3D12_SET_WORK_GRAPH_FLAG_NONE;
        if (graph->backingMemory)
        {
            setProgram.WorkGraph.BackingMemory.StartAddress = graph->backingMemory->getGpuVirtualAddress();
            setProgram.WorkGraph.BackingMemory.SizeInBytes = graph->backingMemory->getDesc().byteSize;
        }
        graphCommandList->SetProgram(&setProgram);

        // The entry record has no data, so none is passed.
        D3D12_DISPATCH_GRAPH_DESC dispatchGraph = {};
        dispatchGraph.Mode = D3D12_DISPATCH_MODE_NODE_CPU_INPUT;
        dispatchGraph.NodeCPUInput.EntrypointIndex = 0;
        dispatchGraph.NodeCPUInput.NumRecords = 1;
        dispatchGraph.NodeCPUInput.pRecords = nullptr;
        dispatchGraph.NodeCPUInput.RecordStrideInBytes = 0;
        graphCommandList->DispatchGraph(&dispatchGraph);
#endif
    }

    // A ray tracing pipeline made only of a DXIL library (Donut_CreateShaderLibrary, lib_6_3 or
    // later) whose HLSL defines its own subobjects: GlobalRootSignature, LocalRootSignature,
    // SubobjectToExportsAssociation, TriangleHitGroup, RaytracingShaderConfig,
    // RaytracingPipelineConfig. exports: the comma-separated names of the shaders and subobjects to
    // take from the library (all of them if empty). The global root signature comes from the
    // library's bytecode too. descriptorCount: the size of its block of descriptors (descriptor
    // tables' views). Release it with Donut_ReleaseObject. D3D12 only; null (after logging why) on
    // failure.
    DONUT_API D3D12LibraryRtPipeline* Donut_CreateD3D12LibraryRtPipeline(App* app, nvrhi::IShaderLibrary* shaderLibrary, const char* exports, int descriptorCount)
    {
#if DONUT_WITH_DX12
        App* a = app;
        nvrhi::IDevice* device = a->device();
        if (device->getGraphicsAPI() != nvrhi::GraphicsAPI::D3D12)
        {
            donut::log::error("DXIL library subobjects need D3D12");
            return nullptr;
        }
        ID3D12Device* d3dDevice = device->getNativeObject(nvrhi::ObjectTypes::D3D12_Device);
        Microsoft::WRL::ComPtr<ID3D12Device5> device5;
        if (FAILED(d3dDevice->QueryInterface(IID_PPV_ARGS(&device5))))
        {
            donut::log::error("Could not access the D3D12 device interface for ray tracing");
            return nullptr;
        }

        D3D12_SHADER_BYTECODE libraryCode = {};
        shaderLibrary->getBytecode(&libraryCode.pShaderBytecode, &libraryCode.BytecodeLength);

        auto pipeline = std::make_shared<D3D12LibraryRtPipeline>();

        // The global root signature defined in the library: CreateRootSignature finds it in the
        // library's bytecode.
        if (FAILED(d3dDevice->CreateRootSignature(0, libraryCode.pShaderBytecode, libraryCode.BytecodeLength,
            IID_PPV_ARGS(&pipeline->globalRootSignature))))
        {
            donut::log::error("Cannot create the global root signature from the library's subobject");
            return nullptr;
        }

        // The state object: the library alone, exporting the shaders and subobjects named.
        CD3DX12_STATE_OBJECT_DESC stateObjectDesc(D3D12_STATE_OBJECT_TYPE_RAYTRACING_PIPELINE);
        auto* library = stateObjectDesc.CreateSubobject<CD3DX12_DXIL_LIBRARY_SUBOBJECT>();
        library->SetDXILLibrary(&libraryCode);
        std::vector<std::wstring> names;
        {
            const std::string list = exports;
            size_t start = 0;
            while (start <= list.size())
            {
                size_t end = list.find(',', start);
                if (end == std::string::npos)
                    end = list.size();
                if (end > start)
                    names.push_back(Widen(list.substr(start, end - start).c_str()));
                start = end + 1;
            }
        }
        for (const std::wstring& name : names)
            library->DefineExport(name.c_str());

        if (FAILED(device5->CreateStateObject(stateObjectDesc, IID_PPV_ARGS(&pipeline->stateObject))))
        {
            donut::log::error("Cannot create the ray tracing state object from the library's subobjects");
            return nullptr;
        }

        // Its descriptors, in NVRHI's shader-visible heap.
        nvrhi::d3d12::IDevice* nvrhiDevice = device->getNativeObject(nvrhi::ObjectTypes::Nvrhi_D3D12_Device);
        pipeline->descriptorHeap = nvrhiDevice->getDescriptorHeap(nvrhi::d3d12::DescriptorHeapType::ShaderResourceView);
        pipeline->samplerHeap = nvrhiDevice->getDescriptorHeap(nvrhi::d3d12::DescriptorHeapType::Sampler);
        if (descriptorCount > 0)
        {
            pipeline->descriptorCount = static_cast<uint32_t>(descriptorCount);
            pipeline->firstDescriptor = pipeline->descriptorHeap->allocateDescriptors(pipeline->descriptorCount);
            pipeline->uavTextures.resize(pipeline->descriptorCount);
            pipeline->srvTextures.resize(pipeline->descriptorCount);
            pipeline->srvBuffers.resize(pipeline->descriptorCount);
        }

        return a->OwnObject(pipeline);
#else
        donut::log::error("DXIL library subobjects need D3D12");
        return nullptr;
#endif
    }

    // The pipeline's shader table: one ray generation record, one miss record, one hit group
    // record with byteSize bytes of local root arguments from data (the hit group's local root
    // signature's, e.g. root constants), each by its export name. Returns 0 (after logging why) on
    // failure.
    DONUT_API int Donut_SetD3D12LibraryRtShaderTable(App* app, D3D12LibraryRtPipeline* pipeline, const char* rayGeneration, const char* miss, const char* hitGroup,
        const void* data, int byteSize)
    {
#if DONUT_WITH_DX12
        Microsoft::WRL::ComPtr<ID3D12StateObjectProperties> properties;
        if (FAILED(pipeline->stateObject.As(&properties)))
            return 0;
        const void* identifiers[3] = {
            properties->GetShaderIdentifier(Widen(rayGeneration).c_str()),
            properties->GetShaderIdentifier(Widen(miss).c_str()),
            properties->GetShaderIdentifier(Widen(hitGroup).c_str()),
        };
        for (const void* identifier : identifiers)
        {
            if (!identifier)
            {
                donut::log::error("A shader table export isn't in the state object");
                return 0;
            }
        }

        return BuildD3D12LibraryRtShaderTable(app, pipeline, identifiers[0], nullptr, 0, identifiers[1], { identifiers[2] }, data, byteSize) ? 1 : 0;
#else
        return 0;
#endif
    }


    // The pipeline's shader table, from several hit groups: a ray generation record with
    // rayGenArgsSize bytes of local root arguments from rayGenArgs (none: 0), a miss record, and
    // recordCount hit group records, record i the hit group named recordHitGroups[i] (an index into
    // the comma-separated hitGroups) with argsSize bytes of local root arguments from
    // recordArgs + i * argsSize. Returns 0 (after logging why) on failure.
    DONUT_API int Donut_SetD3D12LibraryRtShaderTableRecords(App* app, D3D12LibraryRtPipeline* pipeline, const char* rayGeneration, const void* rayGenArgs,
        int rayGenArgsSize, const char* miss, const char* hitGroups, const int* recordHitGroups, int recordCount, const void* recordArgs, int argsSize)
    {
#if DONUT_WITH_DX12
        Microsoft::WRL::ComPtr<ID3D12StateObjectProperties> properties;
        if (FAILED(pipeline->stateObject.As(&properties)))
            return 0;
        const void* rayGenIdentifier = properties->GetShaderIdentifier(Widen(rayGeneration).c_str());
        const void* missIdentifier = properties->GetShaderIdentifier(Widen(miss).c_str());
        std::vector<const void*> groupIdentifiers;
        {
            const std::string list = hitGroups;
            size_t start = 0;
            while (start <= list.size())
            {
                size_t end = list.find(',', start);
                if (end == std::string::npos)
                    end = list.size();
                if (end > start)
                    groupIdentifiers.push_back(properties->GetShaderIdentifier(Widen(list.substr(start, end - start).c_str()).c_str()));
                start = end + 1;
            }
        }
        if (!rayGenIdentifier || !missIdentifier)
        {
            donut::log::error("A shader table export isn't in the state object");
            return 0;
        }
        std::vector<const void*> hitIdentifiers(static_cast<size_t>(recordCount));
        for (int i = 0; i < recordCount; i++)
        {
            const int group = recordHitGroups[i];
            if (group < 0 || size_t(group) >= groupIdentifiers.size() || !groupIdentifiers[size_t(group)])
            {
                donut::log::error("Shader table record %d names a hit group that isn't in the state object", i);
                return 0;
            }
            hitIdentifiers[size_t(i)] = groupIdentifiers[size_t(group)];
        }
        return BuildD3D12LibraryRtShaderTable(app, pipeline, rayGenIdentifier, rayGenArgs, rayGenArgsSize, missIdentifier, hitIdentifiers,
            recordArgs, argsSize) ? 1 : 0;
#else
        return 0;
#endif
    }

    // The pipeline's descriptor at index: an SRV of a 2D texture, all its levels.
    DONUT_API void Donut_SetD3D12LibraryRtDescriptorTextureSRV(App* app, D3D12LibraryRtPipeline* pipeline, int index, nvrhi::ITexture* texture)
    {
#if DONUT_WITH_DX12
        if (index < 0 || uint32_t(index) >= pipeline->descriptorCount)
            return;
        ID3D12Device* d3dDevice = app->device()->getNativeObject(nvrhi::ObjectTypes::D3D12_Device);
        ID3D12Resource* resource = texture->getNativeObject(nvrhi::ObjectTypes::D3D12_Resource);
        D3D12_SHADER_RESOURCE_VIEW_DESC desc = {};
        desc.Format = nvrhi::d3d12::convertFormat(texture->getDesc().format);
        desc.ViewDimension = D3D12_SRV_DIMENSION_TEXTURE2D;
        desc.Shader4ComponentMapping = D3D12_DEFAULT_SHADER_4_COMPONENT_MAPPING;
        desc.Texture2D.MipLevels = texture->getDesc().mipLevels;
        WriteD3D12LibraryRtDescriptor(pipeline, index, [&](D3D12_CPU_DESCRIPTOR_HANDLE handle) {
            d3dDevice->CreateShaderResourceView(resource, &desc, handle);
        });
        pipeline->srvTextures[index] = texture;
        pipeline->uavTextures[index] = nullptr;
        pipeline->srvBuffers[index] = nullptr;
#endif
    }

    // The pipeline's descriptor at index (of its block): a UAV of a 2D texture's first level. Set
    // descriptors while no frame in flight uses them.
    DONUT_API void Donut_SetD3D12LibraryRtDescriptorTextureUAV(App* app, D3D12LibraryRtPipeline* pipeline, int index, nvrhi::ITexture* texture)
    {
#if DONUT_WITH_DX12
        if (index < 0 || uint32_t(index) >= pipeline->descriptorCount)
            return;
        ID3D12Device* d3dDevice = app->device()->getNativeObject(nvrhi::ObjectTypes::D3D12_Device);
        ID3D12Resource* resource = texture->getNativeObject(nvrhi::ObjectTypes::D3D12_Resource);
        D3D12_UNORDERED_ACCESS_VIEW_DESC desc = {};
        desc.Format = nvrhi::d3d12::convertFormat(texture->getDesc().format);
        desc.ViewDimension = D3D12_UAV_DIMENSION_TEXTURE2D;
        WriteD3D12LibraryRtDescriptor(pipeline, index, [&](D3D12_CPU_DESCRIPTOR_HANDLE handle) {
            d3dDevice->CreateUnorderedAccessView(resource, nullptr, &desc, handle);
        });
        pipeline->uavTextures[index] = texture;
        pipeline->srvTextures[index] = nullptr;
        pipeline->srvBuffers[index] = nullptr;
#endif
    }

    // The pipeline's descriptor at index: an SRV of a whole buffer, raw (a ByteAddressBuffer;
    // structureStride 0) or structured.
    DONUT_API void Donut_SetD3D12LibraryRtDescriptorBufferSRV(App* app, D3D12LibraryRtPipeline* pipeline, int index, nvrhi::IBuffer* buffer, int structureStride)
    {
#if DONUT_WITH_DX12
        if (index < 0 || uint32_t(index) >= pipeline->descriptorCount)
            return;
        ID3D12Device* d3dDevice = app->device()->getNativeObject(nvrhi::ObjectTypes::D3D12_Device);
        ID3D12Resource* resource = buffer->getNativeObject(nvrhi::ObjectTypes::D3D12_Resource);
        const uint64_t byteSize = buffer->getDesc().byteSize;
        D3D12_SHADER_RESOURCE_VIEW_DESC desc = {};
        desc.ViewDimension = D3D12_SRV_DIMENSION_BUFFER;
        desc.Shader4ComponentMapping = D3D12_DEFAULT_SHADER_4_COMPONENT_MAPPING;
        if (structureStride > 0)
        {
            desc.Format = DXGI_FORMAT_UNKNOWN;
            desc.Buffer.NumElements = static_cast<UINT>(byteSize / uint64_t(structureStride));
            desc.Buffer.StructureByteStride = static_cast<UINT>(structureStride);
        }
        else
        {
            desc.Format = DXGI_FORMAT_R32_TYPELESS;
            desc.Buffer.NumElements = static_cast<UINT>(byteSize / 4);
            desc.Buffer.Flags = D3D12_BUFFER_SRV_FLAG_RAW;
        }
        WriteD3D12LibraryRtDescriptor(pipeline, index, [&](D3D12_CPU_DESCRIPTOR_HANDLE handle) {
            d3dDevice->CreateShaderResourceView(resource, &desc, handle);
        });
        pipeline->srvBuffers[index] = buffer;
        pipeline->uavTextures[index] = nullptr;
        pipeline->srvTextures[index] = nullptr;
#endif
    }

    // The global root signature's parameter rootParameter in the dispatches: a descriptor table
    // from the pipeline's descriptor firstDescriptor on; ...
    DONUT_API void Donut_SetD3D12LibraryRtRootDescriptorTable(D3D12LibraryRtPipeline* pipeline, int rootParameter, int firstDescriptor)
    {
#if DONUT_WITH_DX12
        auto& parameter = D3D12LibraryRtRootParameter(pipeline, rootParameter);
        parameter = {};
        parameter.type = D3D12LibraryRtPipeline::RootParameter::Type::DescriptorTable;
        parameter.descriptorOffset = static_cast<uint32_t>(firstDescriptor);
#endif
    }

    // ... a root SRV of an acceleration structure (a TLAS); ...
    DONUT_API void Donut_SetD3D12LibraryRtRootAccelStruct(D3D12LibraryRtPipeline* pipeline, int rootParameter, nvrhi::rt::IAccelStruct* accelStruct)
    {
#if DONUT_WITH_DX12
        auto& parameter = D3D12LibraryRtRootParameter(pipeline, rootParameter);
        parameter = {};
        parameter.type = D3D12LibraryRtPipeline::RootParameter::Type::AccelStruct;
        parameter.accelStruct = accelStruct;
#endif
    }

    // ... a root CBV of a (non-volatile) constant buffer.
    DONUT_API void Donut_SetD3D12LibraryRtRootConstantBuffer(D3D12LibraryRtPipeline* pipeline, int rootParameter, nvrhi::IBuffer* buffer)
    {
#if DONUT_WITH_DX12
        auto& parameter = D3D12LibraryRtRootParameter(pipeline, rootParameter);
        parameter = {};
        parameter.type = D3D12LibraryRtPipeline::RootParameter::Type::ConstantBuffer;
        parameter.buffer = buffer;
#endif
    }

    // Traces width x height rays with the pipeline, its root parameters and shader table, through
    // D3D12 directly: the resources' states set through NVRHI first, NVRHI's own state cleared
    // after (it rebinds everything for the next draw or dispatch).
    DONUT_API void Donut_DispatchD3D12LibraryRays(nvrhi::ICommandList* commandList, D3D12LibraryRtPipeline* pipeline, int width, int height)
    {
#if DONUT_WITH_DX12
        nvrhi::ICommandList* cl = commandList;
        for (const auto& texture : pipeline->uavTextures)
            if (texture)
                cl->setTextureState(texture, nvrhi::AllSubresources, nvrhi::ResourceStates::UnorderedAccess);
        for (const auto& texture : pipeline->srvTextures)
            if (texture)
                cl->setTextureState(texture, nvrhi::AllSubresources, nvrhi::ResourceStates::ShaderResource);
        for (const auto& buffer : pipeline->srvBuffers)
            if (buffer)
                cl->setBufferState(buffer, nvrhi::ResourceStates::ShaderResource);
        for (const auto& parameter : pipeline->rootParameters)
        {
            if (parameter.accelStruct)
                cl->setAccelStructState(parameter.accelStruct, nvrhi::ResourceStates::AccelStructRead);
            if (parameter.buffer)
                cl->setBufferState(parameter.buffer, nvrhi::ResourceStates::ConstantBuffer);
        }
        cl->commitBarriers();

        ID3D12GraphicsCommandList* d3dCommandList = cl->getNativeObject(nvrhi::ObjectTypes::D3D12_GraphicsCommandList);
        Microsoft::WRL::ComPtr<ID3D12GraphicsCommandList4> rtCommandList;
        if (!d3dCommandList || FAILED(d3dCommandList->QueryInterface(IID_PPV_ARGS(&rtCommandList))))
            return;

        ID3D12DescriptorHeap* heaps[] = { pipeline->descriptorHeap->getShaderVisibleHeap(), pipeline->samplerHeap->getShaderVisibleHeap() };
        rtCommandList->SetDescriptorHeaps(2, heaps);
        rtCommandList->SetComputeRootSignature(pipeline->globalRootSignature.Get());
        for (size_t i = 0; i < pipeline->rootParameters.size(); i++)
        {
            const auto& parameter = pipeline->rootParameters[i];
            const UINT index = static_cast<UINT>(i);
            switch (parameter.type)
            {
            case D3D12LibraryRtPipeline::RootParameter::Type::DescriptorTable:
                rtCommandList->SetComputeRootDescriptorTable(index,
                    pipeline->descriptorHeap->getGpuHandle(pipeline->firstDescriptor + parameter.descriptorOffset));
                break;
            case D3D12LibraryRtPipeline::RootParameter::Type::AccelStruct:
                rtCommandList->SetComputeRootShaderResourceView(index, parameter.accelStruct->getDeviceAddress());
                break;
            case D3D12LibraryRtPipeline::RootParameter::Type::ConstantBuffer:
                rtCommandList->SetComputeRootConstantBufferView(index, parameter.buffer->getGpuVirtualAddress());
                break;
            default:
                break;
            }
        }
        rtCommandList->SetPipelineState1(pipeline->stateObject.Get());
        D3D12_DISPATCH_RAYS_DESC desc = pipeline->dispatchDesc;
        desc.Width = static_cast<UINT>(width);
        desc.Height = static_cast<UINT>(height);
        desc.Depth = 1;
        rtCommandList->DispatchRays(&desc);

        cl->clearState();
#endif
    }


    // The highest shader model the device supports, as 0x60 for 6.0 ... 0x69 for 6.9 (D3D_SHADER_MODEL
    // values); 0 on other APIs. Generic programs need 6.8.
    DONUT_API int Donut_GetD3D12ShaderModel(App* app)
    {
#if DONUT_WITH_DX12
        nvrhi::IDevice* device = app->device();
        if (device->getGraphicsAPI() == nvrhi::GraphicsAPI::D3D12)
        {
            ID3D12Device* d3dDevice = device->getNativeObject(nvrhi::ObjectTypes::D3D12_Device);
            D3D12_FEATURE_DATA_SHADER_MODEL shaderModel = { D3D_HIGHEST_SHADER_MODEL };
            if (SUCCEEDED(d3dDevice->CheckFeatureSupport(D3D12_FEATURE_SHADER_MODEL, &shaderModel, sizeof(shaderModel))))
                return static_cast<int>(shaderModel.HighestShaderModel);
        }
#endif
        return 0;
    }

    // A D3D12 generic program: a graphics pipeline made as a state object (an executable one) out
    // of building blocks: the vertex and pixel shaders as DXIL libraries, the input layout, the
    // pipeline's root signature (it must have no bindings the shaders don't), triangles, and the
    // render target formats of the pipeline's framebuffer; the default rasterizer, blend, depth and
    // sample states. The vertex shader is exported as vertexExport (renamed from whatever its entry
    // point is); the pixel shader under its own entry point's name, pixelExport; the input layout's
    // attributes (Donut_CreateInputLayout's) as its input elements. The state object
    // allows additions (Donut_AddD3D12GenericProgram). Release it with Donut_ReleaseObject. D3D12,
    // shader model 6.8 (the Agility SDK runtime: link core/d3d12_agility_sdk.cpp). Null (after
    // logging why) on failure.
    DONUT_API D3D12GenericProgram* Donut_CreateD3D12GenericProgram(App* app, nvrhi::IGraphicsPipeline* pipeline, nvrhi::IInputLayout* inputLayout,
        nvrhi::IShader* vertexShader, const char* vertexExport, nvrhi::IShader* pixelShader, const char* pixelExport, const char* programName)
    {
#if DONUT_WITH_DX12
        App* a = app;
        nvrhi::IDevice* device = a->device();
        if (device->getGraphicsAPI() != nvrhi::GraphicsAPI::D3D12 || Donut_GetD3D12ShaderModel(app) < D3D_SHADER_MODEL_6_8)
        {
            donut::log::error("Generic programs need D3D12 with shader model 6.8");
            return nullptr;
        }
        ID3D12Device* d3dDevice = device->getNativeObject(nvrhi::ObjectTypes::D3D12_Device);
        Microsoft::WRL::ComPtr<ID3D12Device5> device5;
        if (FAILED(d3dDevice->QueryInterface(IID_PPV_ARGS(&device5))))
            return nullptr;

        auto program = std::make_shared<D3D12GenericProgram>();
        program->rootSignature = static_cast<ID3D12RootSignature*>(pipeline->getNativeObject(nvrhi::ObjectTypes::D3D12_RootSignature));
        program->vertexExport = Widen(vertexExport);
        const uint32_t attributeCount = inputLayout->getNumAttributes();
        for (uint32_t i = 0; i < attributeCount; i++)
            program->semanticNames.push_back(inputLayout->getAttributeDesc(i)->name);
        for (uint32_t i = 0; i < attributeCount; i++)
        {
            const nvrhi::VertexAttributeDesc& attribute = *inputLayout->getAttributeDesc(i);
            D3D12_INPUT_ELEMENT_DESC element = {};
            element.SemanticName = program->semanticNames[i].c_str();
            element.Format = nvrhi::d3d12::convertFormat(attribute.format);
            element.InputSlot = attribute.bufferIndex;
            element.AlignedByteOffset = attribute.offset;
            element.InputSlotClass = attribute.isInstanced ? D3D12_INPUT_CLASSIFICATION_PER_INSTANCE_DATA : D3D12_INPUT_CLASSIFICATION_PER_VERTEX_DATA;
            element.InstanceDataStepRate = attribute.isInstanced ? 1 : 0;
            program->inputElements.push_back(element);
        }
        for (nvrhi::Format format : pipeline->getFramebufferInfo().colorFormats)
            program->renderTargetFormats.push_back(nvrhi::d3d12::convertFormat(format));

        CD3DX12_STATE_OBJECT_DESC stateObjectDesc(D3D12_STATE_OBJECT_TYPE_EXECUTABLE);
        const D3D12GenericProgramSubobjects subobjects = AddD3D12GenericProgramSubobjects(stateObjectDesc, *program);
        D3D12_SHADER_BYTECODE vertexCode = {};
        vertexShader->getBytecode(&vertexCode.pShaderBytecode, &vertexCode.BytecodeLength);
        auto* vertexLibrary = stateObjectDesc.CreateSubobject<CD3DX12_DXIL_LIBRARY_SUBOBJECT>();
        vertexLibrary->SetDXILLibrary(&vertexCode);
        // Whatever the shader's name is, exported as vertexExport.
        vertexLibrary->DefineExport(program->vertexExport.c_str(), L"*");
        D3D12_SHADER_BYTECODE pixelCode = {};
        pixelShader->getBytecode(&pixelCode.pShaderBytecode, &pixelCode.BytecodeLength);
        auto* pixelLibrary = stateObjectDesc.CreateSubobject<CD3DX12_DXIL_LIBRARY_SUBOBJECT>();
        // No exports listed: the shader under its own name.
        pixelLibrary->SetDXILLibrary(&pixelCode);
        const std::wstring name = Widen(programName);
        AddD3D12GenericProgramSubobject(stateObjectDesc, *program, subobjects, name, Widen(pixelExport));

        if (FAILED(device5->CreateStateObject(stateObjectDesc, IID_PPV_ARGS(&program->stateObject))))
        {
            donut::log::error("Cannot create the generic program %s", programName);
            return nullptr;
        }
        Microsoft::WRL::ComPtr<ID3D12StateObjectProperties1> properties;
        if (FAILED(program->stateObject.As(&properties)))
            return nullptr;
        program->programIdentifier = properties->GetProgramIdentifier(name.c_str());
        return a->OwnObject(program);
#else
        donut::log::error("Generic programs need D3D12");
        return nullptr;
#endif
    }

    // Another generic program added to a generic program's state object (AddToStateObject): the
    // first one's vertex shader export with another pixel shader (exported under its entry point's
    // name, pixelExport), and the same other building blocks, which the addition defines again (they
    // can't be referred to across additions). The result is a new state object holding both
    // programs. Release it with Donut_ReleaseObject. Null (after logging why) on failure.
    DONUT_API D3D12GenericProgram* Donut_AddD3D12GenericProgram(App* app, D3D12GenericProgram* genericProgram, nvrhi::IShader* pixelShader, const char* pixelExport,
        const char* programName)
    {
#if DONUT_WITH_DX12
        App* a = app;
        ID3D12Device* d3dDevice = a->device()->getNativeObject(nvrhi::ObjectTypes::D3D12_Device);
        Microsoft::WRL::ComPtr<ID3D12Device7> device7;
        if (FAILED(d3dDevice->QueryInterface(IID_PPV_ARGS(&device7))))
            return nullptr;
        const D3D12GenericProgram& base = *genericProgram;

        auto program = std::make_shared<D3D12GenericProgram>();
        program->rootSignature = base.rootSignature;
        program->vertexExport = base.vertexExport;
        program->semanticNames = base.semanticNames;
        program->inputElements = base.inputElements;
        for (size_t i = 0; i < program->inputElements.size(); i++)
            program->inputElements[i].SemanticName = program->semanticNames[i].c_str();
        program->renderTargetFormats = base.renderTargetFormats;

        CD3DX12_STATE_OBJECT_DESC stateObjectDesc(D3D12_STATE_OBJECT_TYPE_EXECUTABLE);
        const D3D12GenericProgramSubobjects subobjects = AddD3D12GenericProgramSubobjects(stateObjectDesc, *program);
        D3D12_SHADER_BYTECODE pixelCode = {};
        pixelShader->getBytecode(&pixelCode.pShaderBytecode, &pixelCode.BytecodeLength);
        auto* pixelLibrary = stateObjectDesc.CreateSubobject<CD3DX12_DXIL_LIBRARY_SUBOBJECT>();
        pixelLibrary->SetDXILLibrary(&pixelCode);
        const std::wstring name = Widen(programName);
        AddD3D12GenericProgramSubobject(stateObjectDesc, *program, subobjects, name, Widen(pixelExport));

        if (FAILED(device7->AddToStateObject(stateObjectDesc, base.stateObject.Get(), IID_PPV_ARGS(&program->stateObject))))
        {
            donut::log::error("Cannot add the generic program %s to the state object", programName);
            return nullptr;
        }
        Microsoft::WRL::ComPtr<ID3D12StateObjectProperties1> properties;
        if (FAILED(program->stateObject.As(&properties)))
            return nullptr;
        program->programIdentifier = properties->GetProgramIdentifier(name.c_str());
        return a->OwnObject(program);
#else
        donut::log::error("Generic programs need D3D12");
        return nullptr;
#endif
    }

    // Draws vertexCount vertices of the draw described (Donut_BeginDraw: its pipeline, framebuffer,
    // vertex buffers, viewport) with a generic program in place of the pipeline: NVRHI sets the
    // state (the framebuffer, the root signature, the vertex buffers, the topology, the viewport),
    // SetProgram replaces the pipeline state with the program, then NVRHI's state is cleared (it
    // rebinds everything for the next draw).
    DONUT_API void Donut_DrawD3D12GenericProgram(FrameContext* frame, D3D12GenericProgram* genericProgram, int vertexCount)
    {
#if DONUT_WITH_DX12
        FrameContext* ctx = frame;
        if (ctx->draw.viewport.viewports.empty())
            ctx->draw.viewport.addViewportAndScissorRect(ctx->draw.framebuffer->getFramebufferInfo().getViewport());
        ctx->commandList->setGraphicsState(ctx->draw);
        ctx->commandList->commitBarriers();

        ID3D12GraphicsCommandList* d3dCommandList = ctx->commandList->getNativeObject(nvrhi::ObjectTypes::D3D12_GraphicsCommandList);
        Microsoft::WRL::ComPtr<ID3D12GraphicsCommandList10> programCommandList;
        if (!d3dCommandList || FAILED(d3dCommandList->QueryInterface(IID_PPV_ARGS(&programCommandList))))
            return;
        D3D12_SET_PROGRAM_DESC setProgram = {};
        setProgram.Type = D3D12_PROGRAM_TYPE_GENERIC_PIPELINE;
        setProgram.GenericPipeline.ProgramIdentifier = genericProgram->programIdentifier;
        programCommandList->SetProgram(&setProgram);
        programCommandList->DrawInstanced(static_cast<UINT>(vertexCount), 1, 0, 0);

        ctx->commandList->clearState();
#endif
    }

    // --- Full renderer (Donut-Samples' feature_demo) ------------------------------------------
    //
    // The pieces of Donut's renderer that feature_demo drives. Functions taking a `view` accept a
    // planar view (Donut_CreatePlanarView) or a stereo one (Donut_CreateStereoView) alike: both
    // derive from donut::engine::IView alone, so their handles are IView pointers too. They
    // record into `commandList`: the frame's (Donut_GetFrameCommandList) or one opened with
    // Donut_OpenCommandList. Framebuffer handles (Donut_GetSceneRenderTargetsFramebuffer,
    // Donut_GetLightProbeCaptureFramebuffer) are valid as long as the object they came from.

    // The directory of the executable (of donut_interop_shared.dll under the JIT), '/'-separated, where
    // the media folder is.
    DONUT_API const char* Donut_GetExecutableDirectory()
    {
        static std::string storage;
        return ReturnString(storage, GetExecutablePath().parent_path().generic_string());
    }

    // Seconds per frame averaged over the last half second or so; 0 until measured.
    DONUT_API double Donut_GetAverageFrameTime(App* app)
    {
        return app->deviceManager->GetAverageFrameTimeSeconds();
    }

    // Window size in pixels, e.g. for placing ImGui windows.
    DONUT_API int Donut_GetWindowWidth(App* app)
    {
        int width = 0, height = 0;
        app->deviceManager->GetWindowDimensions(width, height);
        return width;
    }

    DONUT_API int Donut_GetWindowHeight(App* app)
    {
        int width = 0, height = 0;
        app->deviceManager->GetWindowDimensions(width, height);
        return height;
    }

    // Drops the compiled shaders the app's shader factory cached, so that passes created after
    // this load them from disk again (e.g. after recompiling them).
    DONUT_API void Donut_ClearShaderCache(App* app)
    {
        app->shaderFactory->ClearCache();
    }

    // Destroys resources released since the GPU last finished with them; after Donut_WaitForIdle.
    DONUT_API void Donut_RunGarbageCollection(App* app)
    {
        app->device()->runGarbageCollection();
    }

    // nvrhi::Format values 0 .. count-1, with their names and nvrhi::FormatSupport bits.
    DONUT_API int Donut_GetFormatCount()
    {
        return static_cast<int>(nvrhi::Format::COUNT);
    }

    DONUT_API const char* Donut_GetFormatName(int format)
    {
        return nvrhi::getFormatInfo(static_cast<nvrhi::Format>(format)).name;
    }

    DONUT_API int Donut_QueryFormatSupport(App* app, int format)
    {
        return static_cast<int>(app->device()->queryFormatSupport(static_cast<nvrhi::Format>(format)));
    }

    // --- Scene loading ------------------------------------------------------------------------

    // A scene loader: loads one scene at a time on a thread (Donut_BeginLoadingScene); poll it
    // with Donut_UpdateSceneLoader every frame. Its scenes use the app's texture cache.
    DONUT_API SceneLoader* Donut_CreateSceneLoader(App* app)
    {
        auto loader = std::make_shared<SceneLoader>();
        loader->app = app;
        return app->OwnObject(loader);
    }

    // Non-zero once a scene has loaded, until the next Donut_BeginLoadingScene; unload what
    // references it (the passes' binding caches) before starting another load.
    DONUT_API int Donut_IsSceneLoaded(SceneLoader* sceneLoader)
    {
        return sceneLoader->sceneLoaded ? 1 : 0;
    }

    // Non-zero while the loading thread runs (until Donut_UpdateSceneLoader returns 1).
    DONUT_API int Donut_IsSceneLoading(SceneLoader* sceneLoader)
    {
        return sceneLoader->thread ? 1 : 0;
    }

    // Starts loading a scene file (glTF or .scene.json; absolute, or relative to the executable's
    // directory) on a thread, dropping the current scene: its handle is invalid afterwards.
    DONUT_API void Donut_BeginLoadingScene(SceneLoader* sceneLoader, const char* path)
    {
        auto* loader = sceneLoader;
        App* a = loader->app;

        if (loader->thread)
        {
            loader->thread->join();
            loader->thread.reset();
        }

        loader->sceneLoaded = false;
        loader->allTexturesFinalized = false;

        a->textureCache()->Reset();
        WaitForIdleSynchronized(a->device());
        loader->scene.reset();
        loader->loadedScene.reset();
        a->device()->runGarbageCollection();

        const std::filesystem::path fileName = GetExecutablePath().parent_path() / path;
        loader->thread = std::make_unique<std::thread>([loader, a, fileName]() {
            auto scene = std::make_shared<donut::engine::Scene>(a->device(), *a->shaderFactory,
                std::make_shared<donut::vfs::NativeFileSystem>(), a->textureCache(), nullptr, nullptr);

            const auto startTime = std::chrono::high_resolution_clock::now();
            if (scene->Load(fileName))
            {
                const auto duration = std::chrono::duration_cast<std::chrono::milliseconds>(
                    std::chrono::high_resolution_clock::now() - startTime).count();
                donut::log::info("Scene loading time: %llu ms", static_cast<unsigned long long>(duration));

                loader->loadedScene = std::move(scene);
                loader->sceneLoaded = true;
            }
        });
    }

    // Values returned by Donut_UpdateSceneLoader.
    enum SceneLoaderState
    {
        SceneLoaderState_Loading = 0, // no scene to render yet: draw a splash screen
        SceneLoaderState_Loaded = 1, // the scene has just finished loading, this frame
        SceneLoaderState_Ready = 2,
    };

    // Inside a render callback, every frame, first thing: uploads the textures loaded so far, and
    // finishes the scene once it and all its textures have loaded. A scene that fails to load
    // stays Loading. The uploads use their own command list, so this submits what the frame has
    // recorded so far (NVRHI allows one open immediate command list at a time).
    DONUT_API int Donut_UpdateSceneLoader(SceneLoader* sceneLoader, FrameContext* frame)
    {
        auto* loader = sceneLoader;
        App* a = loader->app;
        FrameContext* ctx = frame;
        ctx->commandList->close();
        a->device()->executeCommandList(ctx->commandList);
        struct Reopen { nvrhi::ICommandList* cl; ~Reopen() { cl->open(); } } reopen{ ctx->commandList };

        const bool anyTexturesProcessed = a->textureCache()->ProcessRenderingThreadCommands(*a->commonPasses(), 20.f);
        if (loader->sceneLoaded && !anyTexturesProcessed)
            loader->allTexturesFinalized = true;

        if (!loader->sceneLoaded || !loader->allTexturesFinalized)
            return SceneLoaderState_Loading;

        if (loader->thread)
        {
            loader->thread->join();
            loader->thread.reset();

            a->textureCache()->ProcessRenderingThreadCommands(*a->commonPasses(), 0.f);
            a->textureCache()->LoadingFinished();

            loader->scene = std::move(loader->loadedScene);
            loader->scene->FinishedLoading(a->deviceManager->GetFrameIndex());
            return SceneLoaderState_Loaded;
        }

        return SceneLoaderState_Ready;
    }

    // The loaded scene (for the Donut_*Scene* functions), or null; valid until the next
    // Donut_BeginLoadingScene.
    DONUT_API donut::engine::Scene* Donut_GetLoadedScene(SceneLoader* sceneLoader)
    {
        return sceneLoader->scene.get();
    }

    // Loading progress as 4 ints into dst: objects loaded, objects total, textures loaded,
    // textures requested.
    DONUT_API void Donut_GetSceneLoadingStats(SceneLoader* sceneLoader, int* dst)
    {
        App* a = sceneLoader->app;
        const auto& stats = donut::engine::Scene::GetLoadingStats();
        const int values[4] = {
            int(stats.ObjectsLoaded.load()), int(stats.ObjectsTotal.load()),
            int(a->textureCache()->GetNumberOfLoadedTextures()), int(a->textureCache()->GetNumberOfRequestedTextures())
        };
        memcpy(dst, values, sizeof(values));
    }

    // The scene files (glTF and .scene.json) under a directory, recursively, as a string list.
    DONUT_API StringList* Donut_FindScenes(App* app, const char* directory)
    {
        donut::vfs::NativeFileSystem fs;
        return app->OwnObject(std::make_shared<std::vector<std::string>>(donut::app::FindScenes(fs, directory)));
    }

    DONUT_API int Donut_GetStringListCount(StringList* stringList)
    {
        return static_cast<int>(stringList->size());
    }

    // Valid as long as the list.
    DONUT_API const char* Donut_GetStringListItem(StringList* stringList, int index)
    {
        return (*stringList)[index].c_str();
    }

    // --- Scene graph queries ------------------------------------------------------------------
    // Handles to lights, cameras, materials and nodes are valid as long as their scene.

    DONUT_API int Donut_GetSceneGraphLightCount(donut::engine::SceneGraph* sceneGraph)
    {
        return static_cast<int>(sceneGraph->GetLights().size());
    }

    DONUT_API donut::engine::Light* Donut_GetSceneGraphLight(donut::engine::SceneGraph* sceneGraph, int index)
    {
        return sceneGraph->GetLights()[index].get();
    }

    // A LightType_* value (light_types.h): 1 directional, 2 spot, 3 point.
    DONUT_API int Donut_GetLightType(donut::engine::Light* light)
    {
        return light->GetLightType();
    }

    DONUT_API const char* Donut_GetLightName(donut::engine::Light* light)
    {
        return light->GetName().c_str();
    }

    // Directional lights only.
    DONUT_API double Donut_GetDirectionalLightIrradiance(donut::engine::Light* light)
    {
        return static_cast<donut::engine::DirectionalLight*>(light)->irradiance;
    }

    DONUT_API void Donut_SetDirectionalLightIrradiance(donut::engine::Light* light, double irradiance)
    {
        static_cast<donut::engine::DirectionalLight*>(light)->irradiance = float(irradiance);
    }

    // The shadow map the light casts shadows with in the forward and deferred passes, or none (null).
    DONUT_API void Donut_SetLightShadowMap(donut::engine::Light* light, ShadowMapTarget* shadowMapTarget)
    {
        light->shadowMap = shadowMapTarget
            ? shadowMapTarget->shadowMap() : nullptr;
    }

    // Cameras defined in the scene file.
    DONUT_API int Donut_GetSceneGraphCameraCount(donut::engine::SceneGraph* sceneGraph)
    {
        return static_cast<int>(sceneGraph->GetCameras().size());
    }

    DONUT_API donut::engine::SceneCamera* Donut_GetSceneGraphCamera(donut::engine::SceneGraph* sceneGraph, int index)
    {
        return sceneGraph->GetCameras()[index].get();
    }

    DONUT_API const char* Donut_GetSceneCameraName(donut::engine::SceneCamera* sceneCamera)
    {
        return sceneCamera->GetName().c_str();
    }

    // The camera's world-to-view / view-to-world matrix: 16 floats into dst (row-major,
    // row-vector convention).
    DONUT_API void Donut_GetSceneCameraWorldToView(donut::engine::SceneCamera* sceneCamera, float* dst)
    {
        const dm::float4x4 m = dm::affineToHomogeneous(sceneCamera->GetWorldToViewMatrix());
        memcpy(dst, &m, sizeof(m));
    }

    DONUT_API void Donut_GetSceneCameraViewToWorld(donut::engine::SceneCamera* sceneCamera, float* dst)
    {
        const dm::float4x4 m = dm::affineToHomogeneous(sceneCamera->GetViewToWorldMatrix());
        memcpy(dst, &m, sizeof(m));
    }

    // Vertical field of view in radians of a perspective camera, or a negative value for other cameras.
    DONUT_API double Donut_GetSceneCameraVerticalFov(donut::engine::SceneCamera* sceneCamera)
    {
        auto* perspective = dynamic_cast<donut::engine::PerspectiveCamera*>(sceneCamera);
        return perspective ? perspective->verticalFov : -1.0;
    }

    // Near plane distance of a perspective camera, or a negative value for other cameras.
    DONUT_API double Donut_GetSceneCameraZNear(donut::engine::SceneCamera* sceneCamera)
    {
        auto* perspective = dynamic_cast<donut::engine::PerspectiveCamera*>(sceneCamera);
        return perspective ? perspective->zNear : -1.0;
    }

    // World-space bounds of a node and its children, as 6 floats into dst: min x, y, z, max x, y, z.
    DONUT_API void Donut_GetNodeBoundingBox(donut::engine::SceneGraphNode* node, float* dst)
    {
        const dm::box3& bounds = node->GetGlobalBoundingBox();
        const float values[6] = { bounds.m_mins.x, bounds.m_mins.y, bounds.m_mins.z, bounds.m_maxs.x, bounds.m_maxs.y, bounds.m_maxs.z };
        memcpy(dst, values, sizeof(values));
    }

    // Like "/Sponza/Mesh_12".
    DONUT_API const char* Donut_GetNodePath(donut::engine::SceneGraphNode* node)
    {
        static std::string storage;
        return ReturnString(storage, node->GetPath().generic_string());
    }

    // Makes the scene re-sort the node's content, e.g. after a material changes domain.
    DONUT_API void Donut_InvalidateNodeContent(donut::engine::SceneGraphNode* node)
    {
        node->InvalidateContent();
    }

    // --- Scene graph editing, JSON and files: what a game over a loaded scene needs (core/rtxpt_game.ts, RTXPT's
    // SampleGame, which runs on any example's Donut scene through these).

    // A new empty node named `name` under `parent` (null: the graph's root).
    DONUT_API donut::engine::SceneGraphNode* Donut_CreateSceneNode(donut::engine::SceneGraph* sceneGraph, donut::engine::SceneGraphNode* parent, const char* name)
    {
        auto node = std::make_shared<donut::engine::SceneGraphNode>();
        node->SetName(name);
        const auto parentNode = parent ? parent->shared_from_this() : sceneGraph->GetRootNode();
        return sceneGraph->Attach(parentNode, node).get();
    }

    // Attaches `node` (a subtree) under `parent`: the node itself if it has no parent yet, else a copy of it
    // (SceneGraph::Attach). Returns the attached node.
    DONUT_API donut::engine::SceneGraphNode* Donut_AttachSceneNode(donut::engine::SceneGraph* sceneGraph, donut::engine::SceneGraphNode* parent, donut::engine::SceneGraphNode* node)
    {
        return sceneGraph->Attach(parent->shared_from_this(), node->shared_from_this()).get();
    }

    // The node's own string (callers may keep it: valid while the node is).
    DONUT_API const char* Donut_GetNodeName(donut::engine::SceneGraphNode* node)
    {
        return node->GetName().c_str();
    }

    DONUT_API int Donut_GetNodeChildCount(donut::engine::SceneGraphNode* node)
    {
        return (int)node->GetNumChildren();
    }

    DONUT_API donut::engine::SceneGraphNode* Donut_GetNodeChild(donut::engine::SceneGraphNode* node, int index)
    {
        return (index >= 0 && index < (int)node->GetNumChildren()) ? node->GetChild(index) : nullptr;
    }

    // The node's local transform (double, as SceneGraphNode keeps it): translation, rotation (x, y, z, w), scaling.
    DONUT_API void Donut_SetNodeTransform(donut::engine::SceneGraphNode* node, double tx, double ty, double tz,
        double rx, double ry, double rz, double rw, double sx, double sy, double sz)
    {
        const dm::double3 translation(tx, ty, tz);
        const dm::dquat rotation = dm::dquat::fromXYZW(dm::double4(rx, ry, rz, rw));
        const dm::double3 scaling(sx, sy, sz);
        node->SetTransform(&translation, &rotation, &scaling);
    }

    DONUT_API void Donut_SetNodeRotation(donut::engine::SceneGraphNode* node, double x, double y, double z, double w)
    {
        node->SetRotation(dm::dquat::fromXYZW(dm::double4(x, y, z, w)));
    }

    // One value of the node's local transform: 0-2 translation, 3-6 rotation (x, y, z, w), 7-9 scaling.
    DONUT_API double Donut_GetNodeTransform(donut::engine::SceneGraphNode* node, int component)
    {
        const dm::double3 t = node->GetTranslation();
        const dm::dquat q = node->GetRotation();
        const dm::double3 s = node->GetScaling();
        const double values[10] = { t.x, t.y, t.z, q.x, q.y, q.z, q.w, s.x, s.y, s.z };
        return (component >= 0 && component < 10) ? values[component] : 0.0;
    }

    // The scale (axis 0-2) of the node's world transform, as updated by the last scene refresh (float).
    DONUT_API double Donut_GetNodeWorldScale(donut::engine::SceneGraphNode* node, int axis)
    {
        dm::float3 scale;
        dm::decomposeAffine<float>(node->GetLocalToWorldTransformFloat(), nullptr, nullptr, &scale);
        return axis == 0 ? scale.x : axis == 1 ? scale.y : scale.z;
    }

    // A camera pose (9 floats: position, direction, up) in the node's local space, into its parent's space, in place.
    DONUT_API void Donut_TransformPoseByNode(donut::engine::SceneGraphNode* node, float* posDirUp)
    {
        dm::daffine3 transformD = dm::scaling(node->GetScaling());
        transformD *= node->GetRotation().toAffine();
        transformD *= dm::translation(node->GetTranslation());
        const dm::affine3 transform = dm::affine3(transformD);
        const dm::float3 pos = transform.transformPoint(dm::float3(posDirUp[0], posDirUp[1], posDirUp[2]));
        const dm::float3 dir = transform.transformVector(dm::float3(posDirUp[3], posDirUp[4], posDirUp[5]));
        const dm::float3 up = transform.transformVector(dm::float3(posDirUp[6], posDirUp[7], posDirUp[8]));
        const float values[9] = { pos.x, pos.y, pos.z, dir.x, dir.y, dir.z, up.x, up.y, up.z };
        std::memcpy(posDirUp, values, sizeof(values));
    }

    // Whether the node's leaf is a light (spot, point, directional, or an application's).
    DONUT_API bool Donut_IsLightNode(donut::engine::SceneGraphNode* node)
    {
        return node->GetLeaf() != nullptr && (node->GetLeaf()->GetContentFlags() & donut::engine::SceneContentFlags::Lights) != 0;
    }

    // A light node's color and, for spot and point lights, intensity and radius, and a spot light's inner and
    // outer angles (degrees; as given: some renderers read a sign, e.g. RTXPT's minimum spot falloff).
    DONUT_API void Donut_SetNodeLight(donut::engine::SceneGraphNode* node, double red, double green, double blue, double intensity,
        double radius, double innerAngle, double outerAngle)
    {
        auto* light = dynamic_cast<donut::engine::Light*>(node->GetLeaf().get());
        if (light == nullptr)
            return;
        light->color = dm::float3(float(red), float(green), float(blue));
        if (auto* spotLight = dynamic_cast<donut::engine::SpotLight*>(light))
        {
            spotLight->radius = float(radius);
            spotLight->intensity = float(intensity);
            spotLight->innerAngle = float(innerAngle);
            spotLight->outerAngle = float(outerAngle);
        }
        if (auto* pointLight = dynamic_cast<donut::engine::PointLight*>(light))
        {
            pointLight->radius = float(radius);
            pointLight->intensity = float(intensity);
        }
    }

    // The scene file's "models" (Scene::GetModels, patches/Donut-scene-models-accessor.patch): their count and each
    // one's import root (null if it has none).
    DONUT_API int Donut_GetSceneModelCount(donut::engine::Scene* scene)
    {
        return (int)scene->GetModels().size();
    }

    DONUT_API donut::engine::SceneGraphNode* Donut_GetSceneModelRoot(donut::engine::Scene* scene, int index)
    {
        const auto& models = scene->GetModels();
        return (index >= 0 && index < (int)models.size()) ? models[index].rootNode.get() : nullptr;
    }

    // A JSON file whose root is an object, owned by the app; null if it can't be read.
    DONUT_API JsonDocument* Donut_LoadJsonDocument(App* app, const char* path)
    {
        std::ifstream file(path);
        if (!file.is_open())
        {
            donut::log::warning("Cannot open the JSON file '%s'", path);
            return nullptr;
        }
        auto document = std::make_shared<JsonDocument>();
        try
        {
            file >> document->root;
        }
        catch (const std::exception& e)
        {
            donut::log::warning("Cannot parse the JSON file '%s': %s", path, e.what());
            return nullptr;
        }
        if (!document->root.isObject())
            return nullptr;
        return app->OwnObject(document);
    }

    // Values by path (JsonDocument::At): whether there is one, an array's or object's size (-1 if neither), a
    // number, bool or string (`defaultValue` where missing or of another type, as Donut's json::Read), and component
    // `component` of a 3- or 4-vector (count) as json::Read reads it (one number for all components; NaN if missing).
    DONUT_API bool Donut_JsonHas(JsonDocument* json, const char* path)
    {
        return !json->At(path).isNull();
    }

    DONUT_API int Donut_JsonGetSize(JsonDocument* json, const char* path)
    {
        const Json::Value& v = json->At(path);
        return (v.isArray() || v.isObject()) ? (int)v.size() : -1;
    }

    DONUT_API double Donut_JsonGetNumber(JsonDocument* json, const char* path, double defaultValue)
    {
        return donut::json::Read<double>(json->At(path), defaultValue);
    }

    DONUT_API bool Donut_JsonGetBool(JsonDocument* json, const char* path, bool defaultValue)
    {
        return donut::json::Read<bool>(json->At(path), defaultValue);
    }

    // The document's own string (callers may keep it: valid while the app is), or defaultValue.
    DONUT_API const char* Donut_JsonGetString(JsonDocument* json, const char* path, const char* defaultValue)
    {
        const Json::Value& value = json->At(path);
        return value.isString() ? value.asCString() : defaultValue;
    }

    DONUT_API double Donut_JsonGetVector(JsonDocument* json, const char* path, int count, int component)
    {
        const Json::Value& v = json->At(path);
        const double nan = std::numeric_limits<double>::quiet_NaN();
        if (count == 3)
        {
            const dm::double3 value = donut::json::Read<dm::double3>(v, dm::double3(nan));
            return component == 0 ? value.x : component == 1 ? value.y : value.z;
        }
        const dm::double4 value = donut::json::Read<dm::double4>(v, dm::double4(nan));
        return component == 0 ? value.x : component == 1 ? value.y : component == 2 ? value.z : value.w;
    }

    // The files in `folder` whose names match `wildcard` (* and ?, case-insensitive), in directory order: their
    // count; Donut_GetListedFile has their paths (each its own string, until the next Donut_ListFiles).
    static std::vector<std::string> s_listedFiles;

    DONUT_API int Donut_ListFiles(const char* folder, const char* wildcard)
    {
        s_listedFiles.clear();
        std::string pattern = "^";
        for (const char* c = wildcard; *c; c++)
        {
            if (*c == '*')
                pattern += ".*";
            else if (*c == '?')
                pattern += '.';
            else if (std::strchr("\\^$.|+()[]{}", *c))
                pattern += std::string("\\") + *c;
            else
                pattern += *c;
        }
        pattern += "$";
        const std::regex regex(pattern, std::regex::icase);
        std::error_code error;
        for (const auto& entry : std::filesystem::directory_iterator(folder, error))
        {
            if (entry.is_regular_file() && std::regex_match(entry.path().filename().string(), regex))
                s_listedFiles.push_back(entry.path().string());
        }
        return (int)s_listedFiles.size();
    }

    DONUT_API const char* Donut_GetListedFile(int index)
    {
        return (index >= 0 && index < (int)s_listedFiles.size()) ? s_listedFiles[index].c_str() : "";
    }

    DONUT_API int Donut_GetSceneGraphMaterialCount(donut::engine::SceneGraph* sceneGraph)
    {
        // ResourceTracker's iterator is forward-only, without iterator_traits for std::distance.
        int count = 0;
        for (const auto& material : sceneGraph->GetMaterials())
        {
            (void)material;
            count++;
        }
        return count;
    }

    DONUT_API donut::engine::Material* Donut_GetSceneGraphMaterial(donut::engine::SceneGraph* sceneGraph, int index)
    {
        for (const auto& material : sceneGraph->GetMaterials())
        {
            if (index-- == 0)
                return material.get();
        }
        return nullptr;
    }

    DONUT_API int Donut_GetMaterialID(donut::engine::Material* material)
    {
        return material->materialID;
    }

    DONUT_API const char* Donut_GetMaterialName(donut::engine::Material* material)
    {
        return material->name.c_str();
    }

    // A donut::engine::MaterialDomain value.
    DONUT_API int Donut_GetMaterialDomain(donut::engine::Material* material)
    {
        return static_cast<int>(material->domain);
    }

    // Marks the material for re-upload of its constants (what the material editor returns).
    DONUT_API void Donut_SetMaterialDirty(donut::engine::Material* material, bool dirty)
    {
        material->dirty = dirty != 0;
    }

    DONUT_API int Donut_GetSceneGraphMeshInstanceCount(donut::engine::SceneGraph* sceneGraph)
    {
        return static_cast<int>(sceneGraph->GetMeshInstances().size());
    }

    // The instance index (what material ID passes write) of the index-th mesh instance.
    DONUT_API int Donut_GetMeshInstanceIndex(donut::engine::SceneGraph* sceneGraph, int index)
    {
        return sceneGraph->GetMeshInstances()[index]->GetInstanceIndex();
    }

    DONUT_API donut::engine::SceneGraphNode* Donut_GetMeshInstanceNode(donut::engine::SceneGraph* sceneGraph, int index)
    {
        return sceneGraph->GetMeshInstances()[index]->GetNode();
    }

    // The geometries of the index-th mesh instance's mesh, and how many indices one of them has:
    // what drawing them from the scene's bindless buffers takes (GeometryData::numIndices).
    DONUT_API int Donut_GetMeshInstanceGeometryCount(donut::engine::SceneGraph* sceneGraph, int index)
    {
        return static_cast<int>(sceneGraph->GetMeshInstances()[index]->GetMesh()->geometries.size());
    }

    DONUT_API int Donut_GetMeshInstanceGeometryIndexCount(donut::engine::SceneGraph* sceneGraph, int index, int geometry)
    {
        return static_cast<int>(sceneGraph->GetMeshInstances()[index]->GetMesh()->geometries[geometry]->numIndices);
    }

    // The emissive color (red, green, blue) and intensity of that geometry's material: 4 floats into dst.
    DONUT_API void Donut_GetMeshInstanceGeometryEmissive(donut::engine::SceneGraph* sceneGraph, int index, int geometry, float* dst)
    {
        const donut::engine::Material& material = *sceneGraph->GetMeshInstances()[index]->GetMesh()->geometries[geometry]->material;
        dst[0] = material.emissiveColor.x;
        dst[1] = material.emissiveColor.y;
        dst[2] = material.emissiveColor.z;
        dst[3] = material.emissiveIntensity;
    }

    // The geometry instances (each mesh instance's geometries, one mesh instance after the other), and the first of
    // the index-th mesh instance's.
    DONUT_API int Donut_GetSceneGraphGeometryInstanceCount(donut::engine::SceneGraph* sceneGraph)
    {
        return static_cast<int>(sceneGraph->GetGeometryInstancesCount());
    }

    DONUT_API int Donut_GetMeshInstanceFirstGeometryInstance(donut::engine::SceneGraph* sceneGraph, int index)
    {
        return sceneGraph->GetMeshInstances()[index]->GetGeometryInstanceIndex();
    }

    // --- Views ----------------------------------------------------------------------------------

    // Two planar views side by side, left and right eye, rendered as one.
    DONUT_API donut::engine::IView* Donut_CreateStereoView(App* app)
    {
        donut::engine::IView* view = app->OwnObject(std::make_shared<donut::engine::StereoPlanarView>());
        return view;
    }

    // Donut_SetPlanarView with the projection offset by a sub-pixel jitter (for temporal
    // anti-aliasing), in pixels.
    DONUT_API void Donut_SetPlanarViewJittered(donut::engine::IView* view, const float* viewMatrix, const float* projMatrix, int width, int height,
        double pixelOffsetX, double pixelOffsetY)
    {
        auto* planarView = static_cast<donut::engine::PlanarView*>(view);
        planarView->SetViewport(nvrhi::Viewport(float(width), float(height)));
        planarView->SetPixelOffset(dm::float2(float(pixelOffsetX), float(pixelOffsetY)));
        planarView->SetMatrices(dm::homogeneousToAffine(LoadMatrix(static_cast<const float*>(viewMatrix))),
            LoadMatrix(static_cast<const float*>(projMatrix)));
        planarView->UpdateCache();
    }

    // Sets a stereo view over width x height pixels: the left eye in the left half, the right
    // eye in the right half, sharing one projection (matrices as for Donut_SetPlanarView).
    DONUT_API void Donut_SetStereoView(donut::engine::IView* view, const float* leftViewMatrix, const float* rightViewMatrix, const float* projMatrix,
        int width, int height, double pixelOffsetX, double pixelOffsetY)
    {
        auto* stereoView = static_cast<donut::engine::StereoPlanarView*>(view);
        const float w = float(width);
        const float h = float(height);
        const dm::float2 pixelOffset = dm::float2(float(pixelOffsetX), float(pixelOffsetY));
        const dm::float4x4 projection = LoadMatrix(static_cast<const float*>(projMatrix));

        stereoView->LeftView.SetViewport(nvrhi::Viewport(w * 0.5f, h));
        stereoView->LeftView.SetPixelOffset(pixelOffset);
        stereoView->LeftView.SetMatrices(dm::homogeneousToAffine(LoadMatrix(static_cast<const float*>(leftViewMatrix))), projection);
        stereoView->LeftView.UpdateCache();

        stereoView->RightView.SetViewport(nvrhi::Viewport(w * 0.5f, w, 0.f, h, 0.f, 1.f));
        stereoView->RightView.SetPixelOffset(pixelOffset);
        stereoView->RightView.SetMatrices(dm::homogeneousToAffine(LoadMatrix(static_cast<const float*>(rightViewMatrix))), projection);
        stereoView->RightView.UpdateCache();
    }

    DONUT_API void Donut_CopyStereoView(donut::engine::IView* dstView, donut::engine::IView* srcView)
    {
        *static_cast<donut::engine::StereoPlanarView*>(dstView) = *static_cast<donut::engine::StereoPlanarView*>(srcView);
    }

    // The left eye's planar view, e.g. for Donut_ThirdPersonCameraSetView.
    DONUT_API donut::engine::IView* Donut_GetStereoLeftView(donut::engine::IView* view)
    {
        return &static_cast<donut::engine::StereoPlanarView*>(view)->LeftView;
    }

    // First person cameras only: Donut_CameraLookAt with an up direction.
    DONUT_API void Donut_CameraLookAtWithUp(donut::app::BaseCamera* camera, double posX, double posY, double posZ,
        double targetX, double targetY, double targetZ, double upX, double upY, double upZ)
    {
        static_cast<donut::app::FirstPersonCamera*>(camera)->LookAt(
            dm::float3(float(posX), float(posY), float(posZ)), dm::float3(float(targetX), float(targetY), float(targetZ)),
            dm::float3(float(upX), float(upY), float(upZ)));
    }

    // First person cameras only: FirstPersonCamera::LookTo (a direction rather than a target point).
    DONUT_API void Donut_CameraLookTo(donut::app::BaseCamera* camera, double posX, double posY, double posZ,
        double dirX, double dirY, double dirZ, double upX, double upY, double upZ)
    {
        static_cast<donut::app::FirstPersonCamera*>(camera)->LookTo(
            dm::float3(float(posX), float(posY), float(posZ)), dm::float3(float(dirX), float(dirY), float(dirZ)),
            dm::float3(float(upX), float(upY), float(upZ)));
    }

    // The camera's position, as 3 floats into dst.
    DONUT_API void Donut_GetCameraPosition(donut::app::BaseCamera* camera, float* dst)
    {
        memcpy(dst, &camera->GetPosition(), sizeof(dm::float3));
    }

    // --- Render targets -------------------------------------------------------------------------

    // Render targets of width x height pixels, multisampled with sampleCount > 1; create new ones
    // when the size or sample count changes.
    DONUT_API SceneRenderTargets* Donut_CreateSceneRenderTargets(App* app, int width, int height, int sampleCount)
    {
        App* a = app;
        auto targets = std::make_shared<SceneRenderTargets>();
        targets->Init(a->device(), dm::uint2(uint32_t(width), uint32_t(height)), uint32_t(sampleCount), true, true);
        return a->OwnObject(targets);
    }

    // Clears the G-buffer (depth to 0, for reverse Z), HDR, LDR and resolved color.
    DONUT_API void Donut_ClearSceneRenderTargets(nvrhi::ICommandList* commandList, SceneRenderTargets* sceneRenderTargets)
    {
        sceneRenderTargets->Clear(commandList);
    }

    // Values of `which` for Donut_GetSceneRenderTargetsTexture.
    enum SceneTexture
    {
        SceneTexture_Depth = 0,
        SceneTexture_HdrColor = 1,
        SceneTexture_LdrColor = 2,
        SceneTexture_MaterialIDs = 3,
        SceneTexture_ResolvedColor = 4,
        SceneTexture_AmbientOcclusion = 5,
        SceneTexture_MotionVectors = 6,
    };

    // Valid as long as the targets.
    DONUT_API nvrhi::ITexture* Donut_GetSceneRenderTargetsTexture(SceneRenderTargets* sceneRenderTargets, int which)
    {
        auto* targets = sceneRenderTargets;
        switch (which)
        {
        case SceneTexture_Depth: return targets->Depth.Get();
        case SceneTexture_HdrColor: return targets->HdrColor.Get();
        case SceneTexture_LdrColor: return targets->LdrColor.Get();
        case SceneTexture_MaterialIDs: return targets->MaterialIDs.Get();
        case SceneTexture_ResolvedColor: return targets->ResolvedColor.Get();
        case SceneTexture_AmbientOcclusion: return targets->AmbientOcclusion.Get();
        case SceneTexture_MotionVectors: return targets->MotionVectors.Get();
        default: return nullptr;
        }
    }

    // Values of `which` for Donut_GetSceneRenderTargetsFramebuffer.
    enum SceneFramebuffer
    {
        SceneFramebuffer_GBuffer = 0, // G-buffer textures and depth
        SceneFramebuffer_Forward = 1, // HDR color and depth
        SceneFramebuffer_Hdr = 2,
        SceneFramebuffer_Ldr = 3,
        SceneFramebuffer_Resolved = 4,
        SceneFramebuffer_MaterialIDs = 5, // material IDs and depth
    };

    DONUT_API FramebufferFactoryRef* Donut_GetSceneRenderTargetsFramebuffer(SceneRenderTargets* sceneRenderTargets, int which)
    {
        auto* targets = sceneRenderTargets;
        switch (which)
        {
        case SceneFramebuffer_GBuffer: return &targets->GBufferFramebuffer;
        case SceneFramebuffer_Forward: return &targets->ForwardFramebuffer;
        case SceneFramebuffer_Hdr: return &targets->HdrFramebuffer;
        case SceneFramebuffer_Ldr: return &targets->LdrFramebuffer;
        case SceneFramebuffer_Resolved: return &targets->ResolvedFramebuffer;
        case SceneFramebuffer_MaterialIDs: return &targets->MaterialIDFramebuffer;
        default: return nullptr;
        }
    }

    // Resolves mip 0 / slice 0 of a multisampled texture into a single-sample one.
    DONUT_API void Donut_ResolveTexture(nvrhi::ICommandList* commandList, nvrhi::ITexture* dstTexture, nvrhi::ITexture* srcTexture)
    {
        const auto subresources = nvrhi::TextureSubresourceSet(0, 1, 0, 1);
        commandList->resolveTexture(dstTexture, subresources,
            srcTexture, subresources);
    }

    // Clears all of an integer texture to value.
    DONUT_API void Donut_ClearTextureUInt(nvrhi::ICommandList* commandList, nvrhi::ITexture* texture, int value)
    {
        commandList->clearTextureUInt(texture, nvrhi::AllSubresources,
            static_cast<uint32_t>(value));
    }

    // --- Multisampling ------------------------------------------------------------------------

    // The sample counts that a color target in colorFormat and a depth buffer in depthFormat
    // (nvrhi::Format values) can both have, as bits (bit n for n samples: 0x1 | 0x2 | 0x4 ...). On
    // Vulkan, the device's framebufferColorSampleCounts & framebufferDepthSampleCounts (as the
    // Vulkan-Samples framework reads them, whatever the formats); on D3D, the counts with
    // multisample quality levels for both formats.
    DONUT_API int Donut_GetSupportedSampleCounts(App* app, int colorFormat, int depthFormat)
    {
        nvrhi::IDevice* device = app->device();
        int counts = 1;
#if DONUT_WITH_VULKAN
        if (device->getGraphicsAPI() == nvrhi::GraphicsAPI::VULKAN)
        {
            const vk::PhysicalDevice physicalDevice = DeviceManagerVKAccess::PhysicalDevice(
                static_cast<DeviceManager_VK*>(app->deviceManager.get()));
            const vk::PhysicalDeviceLimits limits = physicalDevice.getProperties().limits;
            return static_cast<int>(static_cast<uint32_t>(limits.framebufferColorSampleCounts & limits.framebufferDepthSampleCounts));
        }
#endif
#if DONUT_WITH_DX12
        if (device->getGraphicsAPI() == nvrhi::GraphicsAPI::D3D12)
        {
            ID3D12Device* d3dDevice = device->getNativeObject(nvrhi::ObjectTypes::D3D12_Device);
            for (UINT count = 2; count <= D3D12_MAX_MULTISAMPLE_SAMPLE_COUNT; count *= 2)
            {
                bool supported = true;
                for (int format : { colorFormat, depthFormat })
                {
                    D3D12_FEATURE_DATA_MULTISAMPLE_QUALITY_LEVELS levels = {};
                    levels.Format = nvrhi::d3d12::convertFormat(static_cast<nvrhi::Format>(format));
                    levels.SampleCount = count;
                    supported = supported && SUCCEEDED(d3dDevice->CheckFeatureSupport(D3D12_FEATURE_MULTISAMPLE_QUALITY_LEVELS,
                        &levels, sizeof(levels))) && levels.NumQualityLevels > 0;
                }
                if (supported)
                    counts |= static_cast<int>(count);
            }
        }
#endif
#if DONUT_WITH_DX11
        if (device->getGraphicsAPI() == nvrhi::GraphicsAPI::D3D11)
        {
            ID3D11Device* d3dDevice = device->getNativeObject(nvrhi::ObjectTypes::D3D11_Device);
            for (UINT count = 2; count <= D3D11_MAX_MULTISAMPLE_SAMPLE_COUNT; count *= 2)
            {
                bool supported = true;
                for (int format : { colorFormat, depthFormat })
                {
                    UINT levels = 0;
                    supported = supported && SUCCEEDED(d3dDevice->CheckMultisampleQualityLevels(
                        nvrhi::d3d11::convertFormat(static_cast<nvrhi::Format>(format)), count, &levels)) && levels > 0;
                }
                if (supported)
                    counts |= static_cast<int>(count);
            }
        }
#endif
        (void)colorFormat;
        (void)depthFormat;
        return counts;
    }

    // Non-zero if render passes resolve multisampled targets into single-sampled ones as they end
    // (Donut_CreateResolveFramebuffer): Vulkan's dynamic rendering. NVRHI runs D3D11 and D3D12
    // without render passes; resolve there with Donut_ResolveTexture.
    DONUT_API int Donut_HasRenderPassResolve(App* app)
    {
        return app->device()->getGraphicsAPI() == nvrhi::GraphicsAPI::VULKAN ? 1 : 0;
    }

    // The ways render passes can resolve a multisampled depth buffer (Donut_CreateResolveFramebuffer),
    // as bits 1 << ResolveMode (SampleZero 1, Average 2, Min 3, Max 4): Vulkan's
    // supportedDepthResolveModes. 0 without render pass resolves (Donut_HasRenderPassResolve).
    DONUT_API int Donut_GetDepthResolveModes(App* app)
    {
#if DONUT_WITH_VULKAN
        App* a = app;
        if (a->device()->getGraphicsAPI() == nvrhi::GraphicsAPI::VULKAN)
        {
            const vk::PhysicalDevice physicalDevice = DeviceManagerVKAccess::PhysicalDevice(
                static_cast<DeviceManager_VK*>(a->deviceManager.get()));
            auto resolveProperties = vk::PhysicalDeviceDepthStencilResolveProperties();
            vk::PhysicalDeviceProperties2 properties2;
            properties2.pNext = &resolveProperties;
            physicalDevice.getProperties2(&properties2);
            const vk::ResolveModeFlags modes = resolveProperties.supportedDepthResolveModes;
            int bits = 0;
            if (modes & vk::ResolveModeFlagBits::eSampleZero)
                bits |= 1 << int(nvrhi::ResolveMode::SampleZero);
            if (modes & vk::ResolveModeFlagBits::eAverage)
                bits |= 1 << int(nvrhi::ResolveMode::Average);
            if (modes & vk::ResolveModeFlagBits::eMin)
                bits |= 1 << int(nvrhi::ResolveMode::Min);
            if (modes & vk::ResolveModeFlagBits::eMax)
                bits |= 1 << int(nvrhi::ResolveMode::Max);
            return bits;
        }
#endif
        (void)app;
        return 0;
    }

    // Render target (a color format) or depth buffer (a depth format, cleared to clearDepth) of
    // width x height with sampleCount samples (a Texture2DMS when more than 1), that shaders can
    // also read (Texture2DMS<...> there) and that can be resolved; resting at ShaderResource.
    // Returns null on failure.
    DONUT_API nvrhi::ITexture* Donut_CreateMultisampledTexture(App* app, int width, int height, int format, int sampleCount,
        double clearDepth, const char* debugName)
    {
        const auto textureFormat = static_cast<nvrhi::Format>(format);
        auto desc = nvrhi::TextureDesc()
            .setFormat(textureFormat)
            .setWidth(static_cast<uint32_t>(width))
            .setHeight(static_cast<uint32_t>(height))
            .setSampleCount(static_cast<uint32_t>(sampleCount))
            .setDimension(sampleCount > 1 ? nvrhi::TextureDimension::Texture2DMS : nvrhi::TextureDimension::Texture2D)
            .setIsRenderTarget(true)
            .setDebugName(debugName)
            .setInitialState(nvrhi::ResourceStates::ShaderResource)
            .setKeepInitialState(true);
        if (nvrhi::getFormatInfo(textureFormat).hasDepth)
        {
            // Typeless, for the depth-stencil view and the shader resource view to differ in format.
            desc.setIsTypeless(true).setClearValue(nvrhi::Color(float(clearDepth)));
        }

        App* a = app;
        return a->Own(a->device()->createTexture(desc));
    }

    // Framebuffer drawing into colorTexture and depthTexture (either null for none) whose render
    // passes, as they end, resolve the multisampled color into colorResolveTexture and the depth
    // into depthResolveTexture by depthResolveMode (an nvrhi::ResolveMode, one of
    // Donut_GetDepthResolveModes) where those aren't null. Needs Donut_HasRenderPassResolve; NVRHI
    // ends a render pass at every barrier, so a pass with several may resolve several times, with
    // the same result. Returns null on failure.
    DONUT_API nvrhi::IFramebuffer* Donut_CreateResolveFramebuffer(App* app, nvrhi::ITexture* colorTexture, nvrhi::ITexture* colorResolveTexture, nvrhi::ITexture* depthTexture,
        nvrhi::ITexture* depthResolveTexture, int depthResolveMode)
    {
        auto desc = nvrhi::FramebufferDesc();
        if (colorTexture)
        {
            desc.addColorAttachment(colorTexture);
            if (colorResolveTexture)
                desc.addColorResolveAttachment(colorResolveTexture);
        }
        if (depthTexture)
        {
            desc.setDepthAttachment(depthTexture);
            if (depthResolveTexture)
            {
                desc.setDepthResolveAttachment(depthResolveTexture,
                    static_cast<nvrhi::ResolveMode>(depthResolveMode));
            }
        }

        App* a = app;
        return a->Own(a->device()->createFramebuffer(desc));
    }

    // The swap chain's back buffers: their count, and the one at index (valid until the back
    // buffers are resized: recreate what refers to them in the back buffer resizing callback).
    DONUT_API int Donut_GetBackBufferCount(App* app)
    {
        if (app->offscreen)
            return static_cast<int>(app->offscreen->textures.size());
        return static_cast<int>(app->deviceManager->GetBackBufferCount());
    }

    DONUT_API nvrhi::ITexture* Donut_GetBackBuffer(App* app, int index)
    {
        if (app->offscreen)
            return app->offscreen->textures[static_cast<size_t>(index)];
        return app->deviceManager->GetBackBuffer(static_cast<uint32_t>(index));
    }

    // The index of the back buffer the current frame renders into (in a render callback).
    DONUT_API int Donut_GetCurrentBackBufferIndex(App* app)
    {
        if (app->offscreen)
            return static_cast<int>(app->offscreen->current);
        return static_cast<int>(app->deviceManager->GetCurrentBackBufferIndex());
    }

    // The back buffers' format, an nvrhi::Format value (SRGBA8_UNORM with D3D, SBGRA8_UNORM with
    // Vulkan).
    DONUT_API int Donut_GetBackBufferFormat(App* app)
    {
        return static_cast<int>(Donut_GetBackBuffer(app, 0)->getDesc().format);
    }

#ifdef _WIN32
    // A texture another D3D11 device writes and this one's shaders read (e.g. Media Foundation's
    // video frames, Donut_TransferVideoFrame), as the ATG VideoTexture samples make it: a render
    // target, shared through an NT handle; on D3D12 also D3D12_RESOURCE_FLAG_ALLOW_SIMULTANEOUS_ACCESS
    // and D3D12_HEAP_FLAG_SHARED. Resting at ShaderResource.
    struct SharedTexture
    {
        nvrhi::TextureHandle texture;
        HANDLE handle = nullptr;
        ~SharedTexture()
        {
            if (handle)
                CloseHandle(handle);
        }
    };

    // D3D12 and D3D11 only: null with other APIs, and (after logging why) on failure.
    DONUT_API SharedTexture* Donut_CreateSharedTexture(App* app, int width, int height, int format, const char* debugName)
    {
        App* a = app;
        nvrhi::IDevice* device = a->device();
        auto textureDesc = nvrhi::TextureDesc()
            .setWidth(static_cast<uint32_t>(width))
            .setHeight(static_cast<uint32_t>(height))
            .setFormat(static_cast<nvrhi::Format>(format))
            .setIsRenderTarget(true)
            .setDebugName(debugName)
            .setInitialState(nvrhi::ResourceStates::ShaderResource)
            .setKeepInitialState(true);
        auto shared = std::make_shared<SharedTexture>();
#if DONUT_WITH_DX12
        if (device->getGraphicsAPI() == nvrhi::GraphicsAPI::D3D12)
        {
            ID3D12Device* d3dDevice = device->getNativeObject(nvrhi::ObjectTypes::D3D12_Device);
            D3D12_RESOURCE_DESC desc = {};
            desc.Dimension = D3D12_RESOURCE_DIMENSION_TEXTURE2D;
            desc.Width = UINT64(width);
            desc.Height = UINT(height);
            desc.DepthOrArraySize = 1;
            desc.MipLevels = 1;
            desc.Format = nvrhi::d3d12::convertFormat(textureDesc.format);
            desc.SampleDesc.Count = 1;
            desc.Flags = D3D12_RESOURCE_FLAG_ALLOW_RENDER_TARGET | D3D12_RESOURCE_FLAG_ALLOW_SIMULTANEOUS_ACCESS;
            D3D12_HEAP_PROPERTIES heap = {};
            heap.Type = D3D12_HEAP_TYPE_DEFAULT;
            Microsoft::WRL::ComPtr<ID3D12Resource> resource;
            if (FAILED(d3dDevice->CreateCommittedResource(&heap, D3D12_HEAP_FLAG_SHARED, &desc,
                    D3D12_RESOURCE_STATE_PIXEL_SHADER_RESOURCE, nullptr, IID_PPV_ARGS(&resource)))
                || FAILED(d3dDevice->CreateSharedHandle(resource.Get(), nullptr, GENERIC_ALL, nullptr, &shared->handle)))
            {
                donut::log::error("Donut_CreateSharedTexture: cannot create a shared D3D12 texture");
                return nullptr;
            }
            shared->texture = device->createHandleForNativeTexture(nvrhi::ObjectTypes::D3D12_Resource,
                nvrhi::Object(resource.Get()), textureDesc);
        }
#endif
#if DONUT_WITH_DX11
        if (device->getGraphicsAPI() == nvrhi::GraphicsAPI::D3D11)
        {
            ID3D11Device* d3dDevice = device->getNativeObject(nvrhi::ObjectTypes::D3D11_Device);
            D3D11_TEXTURE2D_DESC desc = {};
            desc.Width = UINT(width);
            desc.Height = UINT(height);
            desc.MipLevels = 1;
            desc.ArraySize = 1;
            desc.Format = nvrhi::d3d11::convertFormat(textureDesc.format);
            desc.SampleDesc.Count = 1;
            desc.Usage = D3D11_USAGE_DEFAULT;
            desc.BindFlags = D3D11_BIND_SHADER_RESOURCE | D3D11_BIND_RENDER_TARGET;
            desc.MiscFlags = D3D11_RESOURCE_MISC_SHARED | D3D11_RESOURCE_MISC_SHARED_NTHANDLE;
            Microsoft::WRL::ComPtr<ID3D11Texture2D> texture;
            Microsoft::WRL::ComPtr<IDXGIResource1> dxgiResource;
            if (FAILED(d3dDevice->CreateTexture2D(&desc, nullptr, &texture))
                || FAILED(texture.As(&dxgiResource))
                || FAILED(dxgiResource->CreateSharedHandle(nullptr, DXGI_SHARED_RESOURCE_READ | DXGI_SHARED_RESOURCE_WRITE,
                    nullptr, &shared->handle)))
            {
                donut::log::error("Donut_CreateSharedTexture: cannot create a shared D3D11 texture");
                return nullptr;
            }
            shared->texture = device->createHandleForNativeTexture(nvrhi::ObjectTypes::D3D11_Resource,
                nvrhi::Object(texture.Get()), textureDesc);
        }
#endif
        // Other APIs: none (the caller takes another way).
        if (!shared->texture)
            return nullptr;
        return a->OwnObject(shared);
    }

    // The texture, for bindings; valid as long as the shared texture.
    DONUT_API nvrhi::ITexture* Donut_GetSharedTexture(SharedTexture* sharedTexture)
    {
        return sharedTexture->texture.Get();
    }

    // Its NT handle, for the other device's OpenSharedResource1.
    DONUT_API void* Donut_GetSharedTextureHandle(SharedTexture* sharedTexture)
    {
        return sharedTexture->handle;
    }

    // The LUID of the device's adapter into dst (2 ints: low, high part), e.g. for another API's
    // device on the same GPU. Returns 0 if the API doesn't give it.
    DONUT_API int Donut_GetAdapterLuid(App* app, int* dst)
    {
        nvrhi::IDevice* device = app->device();
        LUID luid = {};
        bool found = false;
#if DONUT_WITH_DX12
        if (device->getGraphicsAPI() == nvrhi::GraphicsAPI::D3D12)
        {
            ID3D12Device* d3dDevice = device->getNativeObject(nvrhi::ObjectTypes::D3D12_Device);
            luid = d3dDevice->GetAdapterLuid();
            found = true;
        }
#endif
#if DONUT_WITH_DX11
        if (device->getGraphicsAPI() == nvrhi::GraphicsAPI::D3D11)
        {
            ID3D11Device* d3dDevice = device->getNativeObject(nvrhi::ObjectTypes::D3D11_Device);
            Microsoft::WRL::ComPtr<IDXGIDevice> dxgiDevice;
            Microsoft::WRL::ComPtr<IDXGIAdapter> adapter;
            DXGI_ADAPTER_DESC desc;
            if (SUCCEEDED(d3dDevice->QueryInterface(IID_PPV_ARGS(&dxgiDevice))) && SUCCEEDED(dxgiDevice->GetAdapter(&adapter))
                && SUCCEEDED(adapter->GetDesc(&desc)))
            {
                luid = desc.AdapterLuid;
                found = true;
            }
        }
#endif
#if DONUT_WITH_VULKAN
        if (device->getGraphicsAPI() == nvrhi::GraphicsAPI::VULKAN)
        {
            auto* vulkanDeviceManager = static_cast<DeviceManager_VK*>(app->deviceManager.get());
            const auto properties = DeviceManagerVKAccess::PhysicalDevice(vulkanDeviceManager).getProperties2<
                vk::PhysicalDeviceProperties2, vk::PhysicalDeviceIDProperties>();
            const auto& id = properties.get<vk::PhysicalDeviceIDProperties>();
            if (id.deviceLUIDValid)
            {
                memcpy(&luid, id.deviceLUID.data(), sizeof(luid));
                found = true;
            }
        }
#endif
        dst[0] = static_cast<int>(luid.LowPart);
        dst[1] = static_cast<int>(luid.HighPart);
        return found ? 1 : 0;
    }

    // The PCI vendor ID of the adapter the device was made on (0x10DE NVIDIA, 0x1002 AMD, 0x8086 Intel); 0 if the API
    // doesn't give it.
    DONUT_API int Donut_GetDeviceVendorId(App* app)
    {
        nvrhi::IDevice* device = app->device();
#if DONUT_WITH_VULKAN
        if (device->getGraphicsAPI() == nvrhi::GraphicsAPI::VULKAN)
        {
            auto* vulkanDeviceManager = static_cast<DeviceManager_VK*>(app->deviceManager.get());
            return static_cast<int>(DeviceManagerVKAccess::PhysicalDevice(vulkanDeviceManager).getProperties().vendorID);
        }
#endif
        int luid[2] = { 0, 0 };
        if (!Donut_GetAdapterLuid(app, luid))
            return 0;
        Microsoft::WRL::ComPtr<IDXGIFactory4> factory;
        Microsoft::WRL::ComPtr<IDXGIAdapter1> adapter;
        DXGI_ADAPTER_DESC1 desc;
        LUID adapterLuid = { static_cast<DWORD>(luid[0]), static_cast<LONG>(luid[1]) };
        if (FAILED(CreateDXGIFactory1(IID_PPV_ARGS(&factory))) || FAILED(factory->EnumAdapterByLuid(adapterLuid, IID_PPV_ARGS(&adapter)))
            || FAILED(adapter->GetDesc1(&desc)))
            return 0;
        return static_cast<int>(desc.VendorId);
    }
#else
    // Shared textures and adapter LUIDs are Windows-only; the wrappers in donut.ts call these on
    // every platform, so elsewhere they exist and report that there is none.
    DONUT_API SharedTexture* Donut_CreateSharedTexture(App* app, int width, int height, int format, const char* debugName)
    {
        (void)app, (void)width, (void)height, (void)format, (void)debugName;
        donut::log::error("Donut_CreateSharedTexture: shared textures need Windows");
        return nullptr;
    }

    DONUT_API nvrhi::ITexture* Donut_GetSharedTexture(SharedTexture* sharedTexture)
    {
        (void)sharedTexture;
        return nullptr;
    }

    DONUT_API void* Donut_GetSharedTextureHandle(SharedTexture* sharedTexture)
    {
        (void)sharedTexture;
        return nullptr;
    }

    DONUT_API int Donut_GetAdapterLuid(App* app, int* dst)
    {
        (void)app;
        dst[0] = 0;
        dst[1] = 0;
        return 0;
    }

    DONUT_API int Donut_GetDeviceVendorId(App* app)
    {
#if DONUT_WITH_VULKAN
        if (app->device()->getGraphicsAPI() == nvrhi::GraphicsAPI::VULKAN)
        {
            auto* vulkanDeviceManager = static_cast<DeviceManager_VK*>(app->deviceManager.get());
            return static_cast<int>(DeviceManagerVKAccess::PhysicalDevice(vulkanDeviceManager).getProperties().vendorID);
        }
#endif
        (void)app;
        return 0;
    }
#endif

    // The color space of what the back buffers hold, a donut::app::SwapChainColorSpace value (0 sRGB,
    // 1 HDR10, 2 scRGB).
    DONUT_API int Donut_GetSwapChainColorSpace(App* app)
    {
        return static_cast<int>(app->deviceManager->GetSwapChainColorSpace());
    }

    // Asks for another color space of the back buffers, from the next frame on (as a resize: the
    // passes' back buffer resizing callbacks run). Returns 0 (and changes nothing) if the swap chain
    // can't present it with its format and display.
    DONUT_API int Donut_SetSwapChainColorSpace(App* app, int colorSpace)
    {
        DeviceManager* deviceManager = app->deviceManager.get();
        const auto value = static_cast<donut::app::SwapChainColorSpace>(colorSpace);
        if (!deviceManager->IsSwapChainColorSpaceSupported(value))
            return 0;
        deviceManager->SetSwapChainColorSpace(value);
        return 1;
    }

    // Changes the back buffers' format (an nvrhi::Format value: RGBA8_UNORM, SRGBA8_UNORM,
    // R10G10B10A2_UNORM or RGBA16_FLOAT), at once, as a resize: the passes' back buffer resizing
    // callbacks run. 8-bit formats are BGRA on Vulkan, as the swap chain Donut creates. Not within a
    // frame (e.g. from a keyboard callback). The color space may fall back to sRGB if the new format
    // can't present it. Returns 0 (and changes nothing) where the swap chain can't have the format
    // (Vulkan surfaces list theirs) or on D3D11.
    DONUT_API int Donut_SetSwapChainFormat(App* app, int format)
    {
        auto newFormat = static_cast<nvrhi::Format>(format);
        const nvrhi::GraphicsAPI api = app->device()->getGraphicsAPI();
        if (api == nvrhi::GraphicsAPI::VULKAN && newFormat == nvrhi::Format::RGBA8_UNORM)
            newFormat = nvrhi::Format::BGRA8_UNORM;
        else if (api == nvrhi::GraphicsAPI::VULKAN && newFormat == nvrhi::Format::SRGBA8_UNORM)
            newFormat = nvrhi::Format::SBGRA8_UNORM;
        DeviceManager* deviceManager = app->deviceManager.get();
        donut::app::DeviceCreationParameters& params = DeviceManagerAccess::Params(deviceManager);

        if (OffscreenBackBuffers* offscreen = app->offscreen.get())
        {
            WaitForIdleSynchronized(app->device());
            for (donut::app::IRenderPass* pass : DeviceManagerAccess::RenderPasses(deviceManager))
                pass->BackBufferResizing();
            for (size_t i = 0; i < offscreen->textures.size(); i++)
            {
                nvrhi::TextureDesc desc = offscreen->textures[i]->getDesc();
                desc.format = newFormat;
                offscreen->textures[i] = app->device()->createTexture(desc);
                offscreen->framebuffers[i] = app->device()->createFramebuffer(
                    nvrhi::FramebufferDesc().addColorAttachment(offscreen->textures[i]));
            }
            params.swapChainFormat = newFormat;
            for (donut::app::IRenderPass* pass : DeviceManagerAccess::RenderPasses(deviceManager))
                pass->BackBufferResized(params.backBufferWidth, params.backBufferHeight, 1);
            return 1;
        }

#if DONUT_WITH_VULKAN
        if (api == nvrhi::GraphicsAPI::VULKAN)
        {
            auto* vulkanDeviceManager = static_cast<DeviceManager_VK*>(deviceManager);
            const vk::Format vkFormat = vk::Format(nvrhi::vulkan::convertFormat(newFormat));
            bool supported = false;
            for (const auto& surfaceFormat : DeviceManagerVKAccess::PhysicalDevice(vulkanDeviceManager).getSurfaceFormatsKHR(
                DeviceManagerVKAccess::WindowSurface(vulkanDeviceManager)))
                supported |= surfaceFormat.format == vkFormat;
            if (!supported)
                return 0;
            WaitForIdleSynchronized(app->device());
            params.swapChainFormat = newFormat;
            DeviceManagerAccess::Resize(deviceManager);
            return 1;
        }
#endif
#if DONUT_WITH_DX12
        if (api == nvrhi::GraphicsAPI::D3D12)
        {
            // CreateSwapChain's DXGI format: sRGB formats as their UNORM ones.
            struct Access : DeviceManager_DX12
            {
                static DXGI_SWAP_CHAIN_DESC1& Desc(DeviceManager_DX12* deviceManager)
                {
                    return deviceManager->*(&Access::m_SwapChainDesc);
                }
            };
            WaitForIdleSynchronized(app->device());
            params.swapChainFormat = newFormat;
            DXGI_FORMAT dxgiFormat = nvrhi::d3d12::convertFormat(newFormat);
            if (newFormat == nvrhi::Format::SRGBA8_UNORM)
                dxgiFormat = DXGI_FORMAT_R8G8B8A8_UNORM;
            else if (newFormat == nvrhi::Format::SBGRA8_UNORM)
                dxgiFormat = DXGI_FORMAT_B8G8R8A8_UNORM;
            Access::Desc(static_cast<DeviceManager_DX12*>(deviceManager)).Format = dxgiFormat;
            DeviceManagerAccess::Resize(deviceManager);
            return 1;
        }
#endif
        return 0;
    }

    // Resizes the back buffers to width x height, as the user resizing the window would (a test of an
    // example's resize path). In test mode the offscreen back buffers are made again at once, between
    // the passes' back buffer resizing and resized callbacks (as Donut_SetSwapChainFormat), so call it
    // outside a frame's render callbacks (e.g. from an animate callback, which runs before them).
    // With a window, the window's client area is set (glfwSetWindowSize: a hidden window stays hidden)
    // and the device manager resizes the swap chain at the start of its next frame. The passes get the
    // swap chain's sample count, as a window resize gives them. Returns 0 (nothing resized) for a size
    // of 0 or less, or without offscreen back buffers or a window.
    DONUT_API int Donut_ResizeBackBuffers(App* app, int width, int height)
    {
        if (width <= 0 || height <= 0)
            return 0;
        DeviceManager* deviceManager = app->deviceManager.get();
        donut::app::DeviceCreationParameters& params = DeviceManagerAccess::Params(deviceManager);
        if (OffscreenBackBuffers* offscreen = app->offscreen.get())
        {
            WaitForIdleSynchronized(app->device());
            for (donut::app::IRenderPass* pass : DeviceManagerAccess::RenderPasses(deviceManager))
                pass->BackBufferResizing();
            for (size_t i = 0; i < offscreen->textures.size(); i++)
            {
                nvrhi::TextureDesc desc = offscreen->textures[i]->getDesc();
                desc.width = uint32_t(width);
                desc.height = uint32_t(height);
                offscreen->textures[i] = app->device()->createTexture(desc);
                offscreen->framebuffers[i] = app->device()->createFramebuffer(
                    nvrhi::FramebufferDesc().addColorAttachment(offscreen->textures[i]));
            }
            params.backBufferWidth = uint32_t(width);
            params.backBufferHeight = uint32_t(height);
            for (donut::app::IRenderPass* pass : DeviceManagerAccess::RenderPasses(deviceManager))
                pass->BackBufferResized(params.backBufferWidth, params.backBufferHeight, params.swapChainSampleCount);
            return 1;
        }
        GLFWwindow* window = deviceManager->GetWindow();
        if (!window)
            return 0;
        glfwSetWindowSize(window, width, height);
        return 1;
    }

    // Whether the display the window is mostly on is in HDR mode (Windows' HDR / advanced color on,
    // an HDR10 output: DXGI_COLOR_SPACE_RGB_FULL_G2084_NONE_P2020), as the ATG samples'
    // DeviceResources::UpdateColorSpace finds it. 0 elsewhere than on Windows.
    DONUT_API int Donut_IsDisplayHdr(App* app)
    {
#ifdef _WIN32
        if (!app->deviceManager->GetWindow())
            return 0;
        HWND hwnd = glfwGetWin32Window(app->deviceManager->GetWindow());
        RECT window;
        if (!hwnd || !GetWindowRect(hwnd, &window))
            return 0;

        IDXGIFactory1* factory = nullptr;
        if (FAILED(CreateDXGIFactory1(IID_PPV_ARGS(&factory))))
            return 0;

        // The output with the largest intersection with the window.
        IDXGIOutput* bestOutput = nullptr;
        long bestArea = -1;
        IDXGIAdapter1* adapter = nullptr;
        for (UINT a = 0; factory->EnumAdapters1(a, &adapter) != DXGI_ERROR_NOT_FOUND; ++a)
        {
            IDXGIOutput* output = nullptr;
            for (UINT o = 0; adapter->EnumOutputs(o, &output) != DXGI_ERROR_NOT_FOUND; ++o)
            {
                DXGI_OUTPUT_DESC desc;
                output->GetDesc(&desc);
                const RECT& r = desc.DesktopCoordinates;
                const long width = std::max(0L, std::min(window.right, r.right) - std::max(window.left, r.left));
                const long height = std::max(0L, std::min(window.bottom, r.bottom) - std::max(window.top, r.top));
                if (width * height > bestArea)
                {
                    if (bestOutput)
                        bestOutput->Release();
                    bestOutput = output;
                    bestArea = width * height;
                }
                else
                {
                    output->Release();
                }
            }
            adapter->Release();
        }
        factory->Release();

        int hdr = 0;
        IDXGIOutput6* output6 = nullptr;
        if (bestOutput && SUCCEEDED(bestOutput->QueryInterface(IID_PPV_ARGS(&output6))))
        {
            DXGI_OUTPUT_DESC1 desc1;
            if (SUCCEEDED(output6->GetDesc1(&desc1)) && desc1.ColorSpace == DXGI_COLOR_SPACE_RGB_FULL_G2084_NONE_P2020)
                hdr = 1;
            output6->Release();
        }
        if (bestOutput)
            bestOutput->Release();
        return hdr;
#else
        (void)app;
        return 0;
#endif
    }

    // --- Shadows ------------------------------------------------------------------------------

    // A cascaded shadow map of numCascades resolution x resolution cascades.
    DONUT_API ShadowMapTarget* Donut_CreateCascadedShadowMap(App* app, int resolution, int numCascades)
    {
        App* a = app;
        auto target = std::make_shared<ShadowMapTarget>();
        target->cascaded = std::make_shared<donut::render::CascadedShadowMap>(a->device(), resolution, numCascades, 0,
            ChooseDepthFormat(a->device()));
        target->cascaded->SetupProxyViews();

        target->framebuffer = std::make_shared<donut::engine::FramebufferFactory>(a->device());
        target->framebuffer->DepthTarget = target->cascaded->GetTexture();
        return a->OwnObject(target);
    }

    static ShadowMapTarget* CreateSlicedShadowMap(App* app, nvrhi::ITexture* texture, int firstSlice, int slices)
    {
        App* a = app;
        auto target = std::make_shared<ShadowMapTarget>();
        target->sliced = std::make_shared<SlicedShadowMap>(a->device(), texture, firstSlice, slices);
        target->framebuffer = std::make_shared<donut::engine::FramebufferFactory>(a->device());
        target->framebuffer->DepthTarget = texture;
        return a->OwnObject(target);
    }

    // A light's shadow map in `slices` slices of a new array texture of arraySize resolution x resolution
    // slices: the first an orthographic view (the cascade), the others per-object shadows, each fitted with
    // Donut_SetupShadowMapViewForBounds. Other lights' shadow maps go in the texture's other slices
    // (Donut_CreateSlicedShadowMapSharing): the forward pass binds one shadow map texture for all lights.
    DONUT_API ShadowMapTarget* Donut_CreateSlicedShadowMap(App* app, int resolution, int arraySize, int slices)
    {
        App* a = app;
        nvrhi::TextureDesc desc;
        desc.width = resolution;
        desc.height = resolution;
        desc.arraySize = arraySize;
        desc.dimension = nvrhi::TextureDimension::Texture2DArray;
        desc.isRenderTarget = true;
        desc.isTypeless = true;
        desc.format = ChooseDepthFormat(a->device());
        desc.debugName = "ShadowMap";
        desc.useClearValue = true;
        desc.clearValue = nvrhi::Color(1.f);
        desc.initialState = nvrhi::ResourceStates::ShaderResource;
        desc.keepInitialState = true;
        nvrhi::TextureHandle texture = a->device()->createTexture(desc);
        return CreateSlicedShadowMap(app, texture, 0, slices);
    }

    // Another light's shadow map as Donut_CreateSlicedShadowMap's, in `slices` slices of its texture from firstSlice.
    DONUT_API ShadowMapTarget* Donut_CreateSlicedShadowMapSharing(App* app, ShadowMapTarget* shadowMapTarget, int firstSlice, int slices)
    {
        nvrhi::ITexture* texture = shadowMapTarget->shadowMap()->GetTexture();
        if (firstSlice < 0 || slices < 1 || firstSlice + slices > int(texture->getDesc().arraySize))
            return nullptr;
        return CreateSlicedShadowMap(app, texture, firstSlice, slices);
    }

    // A planar shadow map of resolution x resolution: one orthographic view for a directional
    // light (Donut_SetupPlanarShadowMapForScene), no cascades. Works wherever a cascaded one does,
    // except the Donut_SetupShadowMapFor* fitting functions, which leave it unchanged.
    DONUT_API ShadowMapTarget* Donut_CreatePlanarShadowMap(App* app, int resolution)
    {
        App* a = app;
        auto target = std::make_shared<ShadowMapTarget>();
        target->planar = std::make_shared<donut::render::PlanarShadowMap>(a->device(), resolution,
            ChooseDepthFormat(a->device()));
        target->planar->SetupProxyView();

        target->framebuffer = std::make_shared<donut::engine::FramebufferFactory>(a->device());
        target->framebuffer->DepthTarget = target->planar->GetTexture();
        return a->OwnObject(target);
    }

    // Fits a planar shadow map's view to a directional light and the whole scene graph's bounds;
    // shadows fade out over fadeRangeWorld (world units) at its edges. Returns 1 if the view
    // changed (the shadow map needs rendering again), 0 if not or for a cascaded shadow map.
    // (patches/Donut-planar-shadow-map-whole-scene-depth-range.patch fixes its depth range.) The
    // bounds grow by 1% of their diagonal first, so that geometry on them (Sponza's flat roofs) isn't
    // on the light's near or far plane: D3D clamps depth there, Vulkan clips (NVRHI turns depth
    // clipping off only with VK_EXT_depth_clip_enable, which the app doesn't enable).
    DONUT_API int Donut_SetupPlanarShadowMapForScene(ShadowMapTarget* shadowMapTarget, donut::engine::Light* light, donut::engine::SceneGraph* sceneGraph, double fadeRangeWorld)
    {
        auto* target = shadowMapTarget;
        if (!target->planar)
            return 0;
        dm::box3 bounds = sceneGraph->GetRootNode()->GetGlobalBoundingBox();
        bounds = bounds.grow(dm::float3(0.01f * dm::length(bounds.diagonal())));
        return target->planar->SetupWholeSceneDirectionalLightView(
            *static_cast<donut::engine::DirectionalLight*>(light),
            bounds, float(fadeRangeWorld)) ? 1 : 0;
    }

    // A cascaded shadow map's cascades, in use or not: its array slices before the per-object shadows'.
    static int ShadowMapCascades(ShadowMapTarget* target)
    {
        return int(target->cascaded->GetTexture()->getDesc().arraySize - target->cascaded->GetNumberOfPerObjectShadows());
    }

    // The view of a shadow map: a planar one's (index 0), a sliced one's index-th, else a cascade (index <
    // cascades) or the per-object shadow index - cascades.
    static donut::render::PlanarShadowMap* ShadowMapView(ShadowMapTarget* target, int index)
    {
        if (target->planar)
            return index == 0 ? target->planar.get() : nullptr;
        if (target->sliced)
            return index >= 0 && index < int(target->sliced->views.size()) ? target->sliced->views[index].get() : nullptr;
        const int cascades = ShadowMapCascades(target);
        if (index < 0 || index >= cascades + int(target->cascaded->GetNumberOfPerObjectShadows()))
            return nullptr;
        // GetCascade hands out only the cascades in use.
        if (index < cascades && index >= int(target->cascaded->GetNumberOfCascades()))
            target->cascaded->SetNumberOfCascadesUnsafe(index + 1);
        const donut::engine::IShadowMap* view = index < cascades ? target->cascaded->GetCascade(uint32_t(index))
            : target->cascaded->GetPerObjectShadow(uint32_t(index - cascades));
        // Both are PlanarShadowMaps; the getters only hand them out const.
        return const_cast<donut::render::PlanarShadowMap*>(static_cast<const donut::render::PlanarShadowMap*>(view));
    }

    // Fits one view of a shadow map (ShadowMapView's index) to a directional light and world-space bounds of 6
    // floats (min x, y, z, max x, y, z; Donut_GetNodeBoundingBox's layout), as Donut_SetupPlanarShadowMapForScene
    // does to the scene's: e.g. the scene in a cascade and a part of it in more detail in a per-object shadow.
    // Fitting a cascade makes the shadow map use at least that many. 1 if the view changed.
    DONUT_API int Donut_SetupShadowMapViewForBounds(ShadowMapTarget* shadowMapTarget, donut::engine::Light* light, int index, const float* bounds, double fadeRangeWorld)
    {
        auto* target = shadowMapTarget;
        donut::render::PlanarShadowMap* view = ShadowMapView(target, index);
        if (!view)
            return 0;
        dm::box3 box(dm::float3(bounds[0], bounds[1], bounds[2]), dm::float3(bounds[3], bounds[4], bounds[5]));
        box = box.grow(dm::float3(0.01f * dm::length(box.diagonal())));
        return view->SetupWholeSceneDirectionalLightView(
            *static_cast<donut::engine::DirectionalLight*>(light),
            box, float(fadeRangeWorld)) ? 1 : 0;
    }

    // The depth texture, one array slice per cascade (one for a planar shadow map).
    DONUT_API nvrhi::ITexture* Donut_GetShadowMapTexture(ShadowMapTarget* shadowMapTarget)
    {
        return shadowMapTarget->shadowMap()->GetTexture();
    }

    // Fits the cascades to a directional light and the first planar view of `view`, out to
    // maxShadowDistance, with cascade split exponent `exponent` (stable: they don't shimmer
    // when the camera moves).
    DONUT_API void Donut_SetupShadowMapForView(ShadowMapTarget* shadowMapTarget, donut::engine::Light* light, donut::engine::IView* view, double maxShadowDistance,
        double zRange, double exponent)
    {
        auto* target = shadowMapTarget;
        if (!target->cascaded)
            return;
        donut::engine::IView* v = view;
        const dm::affine3 viewMatrixInv = v->GetChildView(donut::engine::ViewType::PLANAR, 0)->GetInverseViewMatrix();
        target->cascaded->SetupForPlanarViewStable(
            *static_cast<donut::engine::DirectionalLight*>(light),
            v->GetProjectionFrustum(), viewMatrixInv, float(maxShadowDistance), float(zRange), float(zRange), float(exponent));
    }

    // Same, the view's frustum grown by `grow` first (frustum::grow), as samples that keep volumetric light
    // from leaking past the cascades do.
    DONUT_API void Donut_SetupShadowMapForGrownView(ShadowMapTarget* shadowMapTarget, donut::engine::Light* light, donut::engine::IView* view,
        double grow, double maxShadowDistance, double zRange, double exponent)
    {
        auto* target = shadowMapTarget;
        if (!target->cascaded)
            return;
        const dm::affine3 viewMatrixInv = view->GetChildView(donut::engine::ViewType::PLANAR, 0)->GetInverseViewMatrix();
        target->cascaded->SetupForPlanarViewStable(
            *static_cast<donut::engine::DirectionalLight*>(light),
            view->GetProjectionFrustum().grow(float(grow)), viewMatrixInv, float(maxShadowDistance), float(zRange), float(zRange),
            float(exponent));
    }

    DONUT_API void Donut_ClearShadowMap(nvrhi::ICommandList* commandList, ShadowMapTarget* shadowMapTarget)
    {
        auto* target = shadowMapTarget;
        if (target->cascaded)
            target->cascaded->Clear(commandList);
        else if (target->sliced)
            target->sliced->Clear(commandList);
        else
            target->planar->Clear(commandList);
    }

    // Donut's depth-only pass, with depth biases for shadow maps.
    DONUT_API donut::render::DepthPass* Donut_CreateShadowDepthPass(App* app, int depthBias, double slopeScaledDepthBias)
    {
        App* a = app;
        donut::render::DepthPass::CreateParameters params;
        params.depthBias = depthBias;
        params.slopeScaledDepthBias = float(slopeScaledDepthBias);
        // One constant buffer version per view rendered: shadow maps re-rendered each frame (rtxcr_raster's
        // animated hair: three lights of two slices) need more than the default 16 with frames in flight.
        params.numConstantBufferVersions = 64;
        auto pass = std::make_shared<donut::render::DepthPass>(a->device(), a->sharedCommonPasses());
        pass->Init(*a->shaderFactory, params);
        return a->OwnObject(pass);
    }

    DONUT_API void Donut_ResetDepthPassBindingCache(donut::render::DepthPass* depthPass)
    {
        depthPass->ResetBindingCache();
    }

    // Draws the opaque meshes of a scene graph into all the shadow map's cascades.
    // materialEvents != 0: one GPU marker per material.
    DONUT_API void Donut_RenderShadowDepth(nvrhi::ICommandList* commandList, donut::render::DepthPass* depthPass, ShadowMapTarget* shadowMapTarget, donut::engine::SceneGraph* sceneGraph, int materialEvents)
    {
        auto* target = shadowMapTarget;
        donut::render::InstancedOpaqueDrawStrategy strategy;
        donut::render::DepthPass::Context context;
        donut::render::RenderCompositeView(commandList, &target->shadowMap()->GetView(), nullptr,
            *target->framebuffer, sceneGraph->GetRootNode(), strategy,
            *depthPass, context, "ShadowMap", materialEvents != 0);
    }

    // Donut_RenderShadowDepth into one view of a shadow map (Donut_SetupShadowMapViewForBounds's index): what
    // Donut_RenderShadowDepth leaves out, a per-object shadow.
    DONUT_API void Donut_RenderShadowDepthView(nvrhi::ICommandList* commandList, donut::render::DepthPass* depthPass, ShadowMapTarget* shadowMapTarget, int index, donut::engine::SceneGraph* sceneGraph)
    {
        auto* target = shadowMapTarget;
        donut::render::PlanarShadowMap* view = ShadowMapView(target, index);
        if (!view)
            return;
        donut::render::InstancedOpaqueDrawStrategy strategy;
        donut::render::DepthPass::Context context;
        donut::render::RenderCompositeView(commandList, &view->GetView(), nullptr,
            *target->framebuffer, sceneGraph->GetRootNode(), strategy,
            *depthPass, context, "ShadowMap", false);
    }

    // --- Geometry passes ------------------------------------------------------------------------

    // Donut_CreateForwardShadingPass with options: singlePassCubemap != 0 renders all six faces
    // of a cube map view at once (needs nvrhi::Feature::FastGeometryShader); trackLiveness == 0
    // skips resource liveness tracking.
    DONUT_API donut::render::ForwardShadingPass* Donut_CreateForwardShadingPassWithOptions(App* app, int singlePassCubemap, int trackLiveness)
    {
        App* a = app;
        donut::render::ForwardShadingPass::CreateParameters params;
        params.singlePassCubemap = singlePassCubemap != 0;
        params.trackLiveness = trackLiveness != 0;
        auto pass = std::make_shared<donut::render::ForwardShadingPass>(a->device(), a->sharedCommonPasses());
        pass->Init(*a->shaderFactory, params);
        return a->OwnObject(pass);
    }

    // A forward shading pass whose pixel shader is the example's own (compiled from its shaders/<example>.cfg,
    // bin/shaders/<example>), for the bindings and vertex inputs of Donut's forward_ps.hlsl.
    class CustomPixelShaderForwardShadingPass : public donut::render::ForwardShadingPass
    {
    public:
        using ForwardShadingPass::ForwardShadingPass;
        std::string pixelShaderFile;

    protected:
        nvrhi::ShaderHandle CreatePixelShader(donut::engine::ShaderFactory& shaderFactory, const CreateParameters& params, bool transmissiveMaterial) override
        {
            std::vector<donut::engine::ShaderMacro> macros;
            macros.push_back(donut::engine::ShaderMacro("TRANSMISSIVE_MATERIAL", transmissiveMaterial ? "1" : "0"));
            return shaderFactory.CreateShader(pixelShaderFile.c_str(), "main", &macros, nvrhi::ShaderType::Pixel);
        }
    };

    // Donut's forward shading pass with the example's own pixel shader: fileName (entry point main, macro
    // TRANSMISSIVE_MATERIAL as in Donut's) is the file of the example's shaders. numConstantBufferVersions
    // bounds how many views it can render per frame.
    DONUT_API donut::render::ForwardShadingPass* Donut_CreateForwardShadingPassWithPixelShader(App* app, const char* fileName, int numConstantBufferVersions)
    {
        App* a = app;
        auto pass = std::make_shared<CustomPixelShaderForwardShadingPass>(a->device(), a->sharedCommonPasses());
        pass->pixelShaderFile = std::string("app/") + fileName;
        donut::render::ForwardShadingPass::CreateParameters params;
        params.numConstantBufferVersions = static_cast<uint32_t>(numConstantBufferVersions);
        pass->Init(*a->shaderFactory, params);
        return a->OwnObject(std::static_pointer_cast<donut::render::ForwardShadingPass>(pass));
    }

    DONUT_API void Donut_ResetForwardShadingBindingCache(donut::render::ForwardShadingPass* forwardShadingPass)
    {
        forwardShadingPass->ResetBindingCache();
    }

    // The lights a forward shading pass renders with (Donut_PrepareForwardLights), kept between
    // its draws.
    DONUT_API donut::render::ForwardShadingPass::Context* Donut_CreateForwardShadingContext(App* app)
    {
        return app->OwnObject(std::make_shared<donut::render::ForwardShadingPass::Context>());
    }

    // Uploads a scene graph's lights, a top / bottom ambient term and the enabled probes of a
    // light probe set (or none: null) for Donut_RenderForward with the same context.
    DONUT_API void Donut_PrepareForwardLights(nvrhi::ICommandList* commandList, donut::render::ForwardShadingPass* forwardShadingPass, donut::render::ForwardShadingPass::Context* forwardShadingContext, donut::engine::SceneGraph* sceneGraph,
        double topR, double topG, double topB, double bottomR, double bottomG, double bottomB, LightProbeSet* lightProbeSet)
    {
        std::vector<std::shared_ptr<donut::engine::LightProbe>> lightProbes;
        if (lightProbeSet)
            lightProbes = lightProbeSet->EnabledProbes();

        forwardShadingPass->PrepareLights(
            *forwardShadingContext, commandList,
            sceneGraph->GetLights(), dm::float3(float(topR), float(topG), float(topB)),
            dm::float3(float(bottomR), float(bottomG), float(bottomB)), lightProbes);
    }

    // Draws a scene graph's opaque (transparent == 0) or transparent meshes with a forward shading
    // pass into a framebuffer, as seen by view; previousView (or null) is for motion vectors.
    // `name` labels the GPU marker; materialEvents != 0 adds one per material.
    DONUT_API void Donut_RenderForward(nvrhi::ICommandList* commandList, donut::render::ForwardShadingPass* forwardShadingPass, donut::render::ForwardShadingPass::Context* forwardShadingContext, donut::engine::IView* view,
        donut::engine::IView* previousView, FramebufferFactoryRef* framebuffer, donut::engine::SceneGraph* sceneGraph, int transparent, const char* name, int materialEvents)
    {
        donut::render::InstancedOpaqueDrawStrategy opaqueStrategy;
        donut::render::TransparentDrawStrategy transparentStrategy;
        donut::render::IDrawStrategy& strategy = transparent
            ? static_cast<donut::render::IDrawStrategy&>(transparentStrategy) : opaqueStrategy;

        donut::render::RenderCompositeView(commandList, view,
            previousView ? previousView : nullptr, **framebuffer,
            sceneGraph->GetRootNode(), strategy, *forwardShadingPass,
            *forwardShadingContext, name, materialEvents != 0);
    }

    // Donut_CreateGBufferFillPass with options: enableMotionVectors != 0 writes motion vectors
    // (and stencilWriteMask into the stencil where it does, for TAA).
    DONUT_API donut::render::GBufferFillPass* Donut_CreateGBufferFillPassWithOptions(App* app, int enableMotionVectors, int stencilWriteMask)
    {
        App* a = app;
        donut::render::GBufferFillPass::CreateParameters params;
        params.enableMotionVectors = enableMotionVectors != 0;
        params.stencilWriteMask = static_cast<uint8_t>(stencilWriteMask);
        auto pass = std::make_shared<donut::render::GBufferFillPass>(a->device(), a->sharedCommonPasses());
        pass->Init(*a->shaderFactory, params);
        return a->OwnObject(pass);
    }

    DONUT_API void Donut_ResetGBufferFillBindingCache(donut::render::GBufferFillPass* gbufferFillPass)
    {
        gbufferFillPass->ResetBindingCache();
    }

    // Draws a scene graph's opaque meshes into the targets' G-buffer, as seen by view (and, for
    // motion vectors, previousView).
    DONUT_API void Donut_RenderGBufferFill(nvrhi::ICommandList* commandList, donut::render::GBufferFillPass* gbufferFillPass, donut::engine::IView* view, donut::engine::IView* previousView,
        SceneRenderTargets* sceneRenderTargets, donut::engine::SceneGraph* sceneGraph, int materialEvents)
    {
        donut::render::InstancedOpaqueDrawStrategy strategy;
        donut::render::GBufferFillPass::Context context;
        donut::render::RenderCompositeView(commandList, view, previousView,
            *sceneRenderTargets->GBufferFramebuffer, sceneGraph->GetRootNode(), strategy,
            *gbufferFillPass, context, "GBufferFill", materialEvents != 0);
    }

    // Donut's material ID pass: writes each pixel's material ID and instance index (RG16_UINT).
    DONUT_API donut::render::MaterialIDPass* Donut_CreateMaterialIDPass(App* app, int stencilWriteMask)
    {
        App* a = app;
        donut::render::GBufferFillPass::CreateParameters params;
        params.enableMotionVectors = false;
        params.stencilWriteMask = static_cast<uint8_t>(stencilWriteMask);
        auto pass = std::make_shared<donut::render::MaterialIDPass>(a->device(), a->sharedCommonPasses());
        pass->Init(*a->shaderFactory, params);
        return a->OwnObject(pass);
    }

    // Draws a scene graph's opaque (transparent == 0) or transparent meshes into the targets'
    // material IDs.
    DONUT_API void Donut_RenderMaterialIDs(nvrhi::ICommandList* commandList, donut::render::MaterialIDPass* materialIdPass, donut::engine::IView* view, donut::engine::IView* previousView,
        SceneRenderTargets* sceneRenderTargets, donut::engine::SceneGraph* sceneGraph, int transparent)
    {
        donut::render::InstancedOpaqueDrawStrategy opaqueStrategy;
        donut::render::TransparentDrawStrategy transparentStrategy;
        donut::render::IDrawStrategy& strategy = transparent
            ? static_cast<donut::render::IDrawStrategy&>(transparentStrategy) : opaqueStrategy;

        donut::render::MaterialIDPass::Context context;
        donut::render::RenderCompositeView(commandList, view, previousView,
            *sceneRenderTargets->MaterialIDFramebuffer, sceneGraph->GetRootNode(), strategy,
            *materialIdPass, context,
            transparent ? "MaterialID - Translucent" : "MaterialID");
    }

    // Lights the targets' G-buffer into their HDR color with a scene graph's lights, a top /
    // bottom ambient term, the targets' ambient occlusion (useAmbientOcclusion != 0) and a light
    // probe set (or none: null).
    DONUT_API void Donut_RenderDeferredLightingToHdr(nvrhi::ICommandList* commandList, donut::render::DeferredLightingPass* deferredLightingPass, donut::engine::IView* view, SceneRenderTargets* sceneRenderTargets,
        donut::engine::SceneGraph* sceneGraph, bool useAmbientOcclusion, double topR, double topG, double topB,
        double bottomR, double bottomG, double bottomB, LightProbeSet* lightProbeSet)
    {
        auto* targets = sceneRenderTargets;

        donut::render::DeferredLightingPass::Inputs inputs;
        inputs.SetGBuffer(*targets);
        inputs.ambientOcclusion = useAmbientOcclusion ? targets->AmbientOcclusion.Get() : nullptr;
        inputs.ambientColorTop = dm::float3(float(topR), float(topG), float(topB));
        inputs.ambientColorBottom = dm::float3(float(bottomR), float(bottomG), float(bottomB));
        inputs.lights = &sceneGraph->GetLights();
        inputs.lightProbes = lightProbeSet ? &lightProbeSet->probes : nullptr;
        inputs.output = targets->HdrColor;

        deferredLightingPass->Render(
            commandList, *view, inputs);
    }

    // --- Post-processing and other passes -----------------------------------------------------

    // Donut's SSAO over the targets' depth and G-buffer normals, into their ambient occlusion.
    // Single-sample targets only.
    DONUT_API donut::render::SsaoPass* Donut_CreateSsaoPass(App* app, SceneRenderTargets* sceneRenderTargets)
    {
        App* a = app;
        auto* targets = sceneRenderTargets;
        return a->OwnObject(std::make_shared<donut::render::SsaoPass>(a->device(), a->shaderFactory, a->sharedCommonPasses(),
            targets->Depth, targets->GBufferNormals, targets->AmbientOcclusion));
    }

    // With default parameters.
    DONUT_API void Donut_RenderSsao(nvrhi::ICommandList* commandList, donut::render::SsaoPass* ssaoPass, donut::engine::IView* view)
    {
        ssaoPass->Render(commandList,
            donut::render::SsaoParameters(), *view);
    }

    // Donut's procedural sky, drawn where the framebuffer's depth is still clear.
    DONUT_API donut::render::SkyPass* Donut_CreateSkyPass(App* app, FramebufferFactoryRef* framebuffer, donut::engine::IView* view)
    {
        App* a = app;
        return a->OwnObject(std::make_shared<donut::render::SkyPass>(a->device(), a->shaderFactory, a->sharedCommonPasses(),
            *framebuffer, *view));
    }

    // Donut's environment map background: a lat-long (2D) or cube map texture drawn where the
    // framebuffer's depth is still clear. The view must be set up first (its depth direction picks
    // the pipeline).
    DONUT_API donut::render::EnvironmentMapPass* Donut_CreateEnvironmentMapPass(App* app, FramebufferFactoryRef* framebuffer, donut::engine::IView* view, nvrhi::ITexture* environmentMap)
    {
        App* a = app;
        return a->OwnObject(std::make_shared<donut::render::EnvironmentMapPass>(a->device(), a->shaderFactory,
            a->sharedCommonPasses(), *framebuffer, *view,
            environmentMap));
    }

    DONUT_API void Donut_RenderEnvironmentMap(nvrhi::ICommandList* commandList, donut::render::EnvironmentMapPass* environmentMapPass, donut::engine::IView* view)
    {
        environmentMapPass->Render(commandList, *view);
    }

    // Draws the sky around a directional light; the SkyParameters not given keep their defaults.
    DONUT_API void Donut_RenderSky(nvrhi::ICommandList* commandList, donut::render::SkyPass* skyPass, donut::engine::IView* view, donut::engine::Light* light, double brightness,
        double glowSize, double glowSharpness, double glowIntensity, double horizonSize)
    {
        donut::render::SkyParameters params;
        params.brightness = float(brightness);
        params.glowSize = float(glowSize);
        params.glowSharpness = float(glowSharpness);
        params.glowIntensity = float(glowIntensity);
        params.horizonSize = float(horizonSize);
        skyPass->Render(commandList, *view,
            *static_cast<donut::engine::DirectionalLight*>(light), params);
    }

    // Donut's TAA over the targets: resolves HDR color into resolved color with Catmull-Rom
    // filtering, using motion vectors where the stencil has motionVectorStencilMask set.
    DONUT_API donut::render::TemporalAntiAliasingPass* Donut_CreateSceneTemporalAntiAliasingPass(App* app, donut::engine::IView* view, SceneRenderTargets* sceneRenderTargets, int motionVectorStencilMask)
    {
        App* a = app;
        auto* targets = sceneRenderTargets;

        donut::render::TemporalAntiAliasingPass::CreateParameters params;
        params.sourceDepth = targets->Depth;
        params.motionVectors = targets->MotionVectors;
        params.unresolvedColor = targets->HdrColor;
        params.resolvedColor = targets->ResolvedColor;
        params.feedback1 = targets->TemporalFeedback1;
        params.feedback2 = targets->TemporalFeedback2;
        params.motionVectorStencilMask = static_cast<uint32_t>(motionVectorStencilMask);
        params.useCatmullRomFilter = true;

        return a->OwnObject(std::make_shared<donut::render::TemporalAntiAliasingPass>(a->device(), a->shaderFactory,
            a->sharedCommonPasses(), *view, params));
    }

    // A donut::render::TemporalAntiAliasingJitter value: 0 MSAA, 1 Halton, 2 R2, 3 white noise.
    DONUT_API void Donut_SetTemporalJitter(donut::render::TemporalAntiAliasingPass* temporalAntiAliasingPass, int jitter)
    {
        temporalAntiAliasingPass->SetJitter(
            static_cast<donut::render::TemporalAntiAliasingJitter>(jitter));
    }

    // This frame's sub-pixel jitter, as 2 floats into dst (for Donut_SetPlanarViewJittered).
    DONUT_API void Donut_GetTemporalPixelOffset(donut::render::TemporalAntiAliasingPass* temporalAntiAliasingPass, float* dst)
    {
        const dm::float2 offset = temporalAntiAliasingPass->GetCurrentPixelOffset();
        memcpy(dst, &offset, sizeof(offset));
    }

    // Donut_RenderMotionVectors for any view.
    DONUT_API void Donut_RenderViewMotionVectors(nvrhi::ICommandList* commandList, donut::render::TemporalAntiAliasingPass* temporalAntiAliasingPass, donut::engine::IView* view, donut::engine::IView* previousView)
    {
        temporalAntiAliasingPass->RenderMotionVectors(
            commandList, *view, *previousView);
    }

    // Donut_TemporalResolve for any view, with history clamping on or off.
    DONUT_API void Donut_TemporalResolveView(nvrhi::ICommandList* commandList, donut::render::TemporalAntiAliasingPass* temporalAntiAliasingPass, donut::engine::IView* view, int feedbackIsValid,
        int enableHistoryClamping)
    {
        donut::render::TemporalAntiAliasingParameters params;
        params.enableHistoryClamping = enableHistoryClamping != 0;
        temporalAntiAliasingPass->TemporalResolve(
            commandList, params, feedbackIsValid != 0, *view, *view);
    }

    // Moves on to the next jitter offset; once per frame.
    DONUT_API void Donut_AdvanceTemporalFrame(donut::render::TemporalAntiAliasingPass* temporalAntiAliasingPass)
    {
        temporalAntiAliasingPass->AdvanceFrame();
    }

    // Donut's tone mapping with eye adaptation, into a framebuffer. Pass the tone mapping pass
    // this one replaces (or null) to keep its adapted exposure.
    DONUT_API donut::render::ToneMappingPass* Donut_CreateToneMappingPass(App* app, FramebufferFactoryRef* framebuffer, donut::engine::IView* view, donut::render::ToneMappingPass* previousToneMappingPass)
    {
        App* a = app;
        donut::render::ToneMappingPass::CreateParameters params;
        if (previousToneMappingPass)
            params.exposureBufferOverride = previousToneMappingPass->GetExposureBuffer();
        return a->OwnObject(std::make_shared<donut::render::ToneMappingPass>(a->device(), a->shaderFactory,
            a->sharedCommonPasses(), *framebuffer, *view, params));
    }

    // Once per frame, with the frame time in seconds (for eye adaptation).
    DONUT_API void Donut_AdvanceToneMappingFrame(donut::render::ToneMappingPass* toneMappingPass, double elapsedSeconds)
    {
        toneMappingPass->AdvanceFrame(float(elapsedSeconds));
    }

    DONUT_API void Donut_ResetExposure(nvrhi::ICommandList* commandList, donut::render::ToneMappingPass* toneMappingPass, double initialExposure)
    {
        toneMappingPass->ResetExposure(commandList, float(initialExposure));
    }

    // Tone maps an HDR texture with default parameters. instantAdaptation != 0 sets the exposure
    // to this frame's at once (eye adaptation speeds 0, as Donut's feature demo does right after
    // Donut_ResetExposure); otherwise it adapts at the default speeds over the frame time of
    // Donut_AdvanceToneMappingFrame, and stays as it is while that is 0 (never advanced).
    DONUT_API void Donut_RenderToneMapping(nvrhi::ICommandList* commandList, donut::render::ToneMappingPass* toneMappingPass, donut::engine::IView* view, nvrhi::ITexture* sourceTexture, int instantAdaptation)
    {
        donut::render::ToneMappingParameters params;
        if (instantAdaptation)
        {
            params.eyeAdaptationSpeedUp = 0.f;
            params.eyeAdaptationSpeedDown = 0.f;
        }
        toneMappingPass->SimpleRender(commandList, params,
            *view, sourceTexture);
    }

    // Donut_RenderToneMapping with the exposure set: the scale exp2(exposureBias) over the adapted
    // luminance, which adapts within [minAdaptedLuminance, maxAdaptedLuminance].
    DONUT_API void Donut_RenderToneMappingWithExposure(nvrhi::ICommandList* commandList, donut::render::ToneMappingPass* toneMappingPass, donut::engine::IView* view, nvrhi::ITexture* sourceTexture, int instantAdaptation,
        double exposureBias, double minAdaptedLuminance, double maxAdaptedLuminance)
    {
        donut::render::ToneMappingParameters params;
        if (instantAdaptation)
        {
            params.eyeAdaptationSpeedUp = 0.f;
            params.eyeAdaptationSpeedDown = 0.f;
        }
        params.exposureBias = float(exposureBias);
        params.minAdaptedLuminance = float(minAdaptedLuminance);
        params.maxAdaptedLuminance = float(maxAdaptedLuminance);
        toneMappingPass->SimpleRender(commandList, params,
            *view, sourceTexture);
    }

    // Donut's bloom, blended into a framebuffer's color.
    DONUT_API donut::render::BloomPass* Donut_CreateBloomPass(App* app, FramebufferFactoryRef* framebuffer, donut::engine::IView* view)
    {
        App* a = app;
        return a->OwnObject(std::make_shared<donut::render::BloomPass>(a->device(), a->shaderFactory, a->sharedCommonPasses(),
            *framebuffer, *view));
    }

    // Blurs sourceTexture (Gaussian sigma in pixels) and adds it to the framebuffer, weighted by alpha.
    DONUT_API void Donut_RenderBloom(nvrhi::ICommandList* commandList, donut::render::BloomPass* bloomPass, FramebufferFactoryRef* framebuffer, donut::engine::IView* view, nvrhi::ITexture* sourceTexture,
        double sigma, double alpha)
    {
        bloomPass->Render(commandList, *framebuffer,
            *view, sourceTexture, float(sigma), float(alpha));
    }

    // --- Passes over render targets an example lays out itself ---------------------------------
    // (streamline_demo's, as the Streamline Sample's RenderTargets: a Donut G-buffer and textures of
    // their own formats, with framebuffer factories over them.)

    // A G-buffer as Donut_CreateGBufferTargets', with motion vectors (RG16_FLOAT, written by the G-buffer
    // fill pass and TAA's camera motion pass); Donut_GetGBufferTexture's MotionVectors.
    DONUT_API GBufferTargets* Donut_CreateGBufferTargetsWithMotionVectors(App* app, int width, int height, int reverseDepth)
    {
        App* a = app;
        auto targets = std::make_shared<GBufferTargets>();
        targets->Init(a->device(), dm::uint2(uint32_t(width), uint32_t(height)), 1, true, reverseDepth != 0);
        return a->OwnObject(targets);
    }

    // The G-buffer's framebuffer (its textures and depth), for Donut_RenderGBufferFillTargets.
    DONUT_API FramebufferFactoryRef* Donut_GetGBufferFramebuffer(GBufferTargets* gbufferTargets)
    {
        return &gbufferTargets->GBufferFramebuffer;
    }

    // A render target of `format` cleared to 0 (fast), resting at initialState (an nvrhi::ResourceStates
    // value); also a UAV if isUAV != 0.
    DONUT_API nvrhi::ITexture* Donut_CreateRenderTargetTextureInState(App* app, int width, int height, int format, int isUAV,
        int initialState, const char* debugName)
    {
        nvrhi::TextureDesc desc;
        desc.width = static_cast<uint32_t>(width);
        desc.height = static_cast<uint32_t>(height);
        desc.format = static_cast<nvrhi::Format>(format);
        desc.isRenderTarget = true;
        desc.isUAV = isUAV != 0;
        desc.useClearValue = true;
        desc.clearValue = nvrhi::Color(0.f);
        desc.initialState = static_cast<nvrhi::ResourceStates>(initialState);
        desc.keepInitialState = true;
        desc.debugName = debugName;
        return app->Own(app->device()->createTexture(desc));
    }

    // A framebuffer factory over a color target and / or a depth target (either may be null), for the
    // passes that draw into one (sky, bloom, tone mapping, Donut_BlitTextureToFramebuffer).
    DONUT_API FramebufferFactoryRef* Donut_CreateFramebufferFactory(App* app, nvrhi::ITexture* colorTexture, nvrhi::ITexture* depthTexture)
    {
        App* a = app;
        auto factory = std::make_shared<donut::engine::FramebufferFactory>(a->device());
        if (colorTexture)
            factory->RenderTargets = { colorTexture };
        factory->DepthTarget = depthTexture;
        return a->OwnObject(std::make_shared<FramebufferFactoryRef>(factory));
    }

    // Stretches a texture over a framebuffer factory's framebuffer for view (CommonRenderPasses::BlitTexture).
    DONUT_API void Donut_BlitTextureToFramebuffer(App* app, nvrhi::ICommandList* commandList, FramebufferFactoryRef* framebuffer,
        donut::engine::IView* view, nvrhi::ITexture* texture)
    {
        App* a = app;
        a->frameCommonPasses(commandList)->BlitTexture(commandList, (*framebuffer)->GetFramebuffer(*view), texture,
            a->bindingCache());
    }

    // Donut_RenderGBufferFill into a Donut_CreateGBufferTargetsWithMotionVectors G-buffer.
    DONUT_API void Donut_RenderGBufferFillTargets(nvrhi::ICommandList* commandList, donut::render::GBufferFillPass* gbufferFillPass, donut::engine::IView* view,
        donut::engine::IView* previousView, GBufferTargets* gbufferTargets, donut::engine::SceneGraph* sceneGraph)
    {
        donut::render::InstancedOpaqueDrawStrategy strategy;
        donut::render::GBufferFillPass::Context context;
        donut::render::RenderCompositeView(commandList, view, previousView,
            *gbufferTargets->GBufferFramebuffer, sceneGraph->GetRootNode(), strategy,
            *gbufferFillPass, context, "GBufferFill");
    }

    // Lights the G-buffer into output (a UAV texture): the scene graph's lights, ambient between the
    // top and bottom colors, times ambientOcclusion (null for none).
    DONUT_API void Donut_RenderDeferredLightingTargets(nvrhi::ICommandList* commandList, donut::render::DeferredLightingPass* deferredLightingPass,
        donut::engine::IView* view, GBufferTargets* gbufferTargets, nvrhi::ITexture* ambientOcclusion, double topR, double topG, double topB,
        double bottomR, double bottomG, double bottomB, donut::engine::SceneGraph* sceneGraph, nvrhi::ITexture* output)
    {
        donut::render::DeferredLightingPass::Inputs inputs;
        inputs.SetGBuffer(*gbufferTargets);
        inputs.ambientOcclusion = ambientOcclusion;
        inputs.ambientColorTop = dm::float3(float(topR), float(topG), float(topB));
        inputs.ambientColorBottom = dm::float3(float(bottomR), float(bottomG), float(bottomB));
        inputs.lights = &sceneGraph->GetLights();
        inputs.output = output;
        deferredLightingPass->Render(commandList, *view, inputs);
    }

    // Donut's SSAO from depth and G-buffer normals into an R8 UAV texture (Donut_RenderSsao renders it).
    DONUT_API donut::render::SsaoPass* Donut_CreateSsaoPassForTextures(App* app, nvrhi::ITexture* depth, nvrhi::ITexture* normals,
        nvrhi::ITexture* output)
    {
        App* a = app;
        return a->OwnObject(std::make_shared<donut::render::SsaoPass>(a->device(), a->shaderFactory, a->sharedCommonPasses(),
            depth, normals, output));
    }

    // Donut's TAA over textures: resolves unresolvedColor into resolvedColor (Catmull-Rom filtering),
    // with motion vectors where the stencil has motionVectorStencilMask set.
    DONUT_API donut::render::TemporalAntiAliasingPass* Donut_CreateTemporalAntiAliasingPassForTextures(App* app, donut::engine::IView* view,
        nvrhi::ITexture* depth, nvrhi::ITexture* motionVectors, nvrhi::ITexture* unresolvedColor, nvrhi::ITexture* resolvedColor,
        nvrhi::ITexture* feedback1, nvrhi::ITexture* feedback2, int motionVectorStencilMask)
    {
        App* a = app;
        donut::render::TemporalAntiAliasingPass::CreateParameters params;
        params.sourceDepth = depth;
        params.motionVectors = motionVectors;
        params.unresolvedColor = unresolvedColor;
        params.resolvedColor = resolvedColor;
        params.feedback1 = feedback1;
        params.feedback2 = feedback2;
        params.motionVectorStencilMask = static_cast<uint32_t>(motionVectorStencilMask);
        params.useCatmullRomFilter = true;
        return a->OwnObject(std::make_shared<donut::render::TemporalAntiAliasingPass>(a->device(), a->shaderFactory,
            a->sharedCommonPasses(), *view, params));
    }

    // Donut_RenderSky with the light's radiance clamped at maxLightRadiance (SkyParameters' 100 by default).
    DONUT_API void Donut_RenderSkyClamped(nvrhi::ICommandList* commandList, donut::render::SkyPass* skyPass, donut::engine::IView* view,
        donut::engine::Light* light, double brightness, double glowSize, double glowSharpness, double glowIntensity, double horizonSize,
        double maxLightRadiance)
    {
        donut::render::SkyParameters params;
        params.brightness = float(brightness);
        params.glowSize = float(glowSize);
        params.glowSharpness = float(glowSharpness);
        params.glowIntensity = float(glowIntensity);
        params.horizonSize = float(horizonSize);
        params.maxLightRadiance = float(maxLightRadiance);
        skyPass->Render(commandList, *view, *static_cast<donut::engine::DirectionalLight*>(light), params);
    }

    // Tone mapping with the eye adaptation's parameters (Donut's defaults: speeds 1 up, 0.5 down, the
    // adapted luminance within 0.02 .. 0.5, exposure bias -0.5).
    DONUT_API void Donut_RenderToneMappingAdapted(nvrhi::ICommandList* commandList, donut::render::ToneMappingPass* toneMappingPass,
        donut::engine::IView* view, nvrhi::ITexture* sourceTexture, double eyeAdaptationSpeedUp, double eyeAdaptationSpeedDown,
        double minAdaptedLuminance, double maxAdaptedLuminance, double exposureBias)
    {
        donut::render::ToneMappingParameters params;
        params.eyeAdaptationSpeedUp = float(eyeAdaptationSpeedUp);
        params.eyeAdaptationSpeedDown = float(eyeAdaptationSpeedDown);
        params.minAdaptedLuminance = float(minAdaptedLuminance);
        params.maxAdaptedLuminance = float(maxAdaptedLuminance);
        params.exposureBias = float(exposureBias);
        toneMappingPass->SimpleRender(commandList, params, *view, sourceTexture);
    }

    // Rebuilds in place, into an open command list, Donut_BuildSceneAccelStructsWithHitGroupStride's acceleration
    // structures: every mesh's BLAS (skinned ones in their current pose), then the TLAS over them (the same
    // hitGroupStride), from the instances' current transforms.
    DONUT_API void Donut_RebuildSceneAccelStructs(nvrhi::ICommandList* commandList, SceneAccelStructs* sceneAccelStructs, donut::engine::Scene* scene,
        int hitGroupStride)
    {
        const auto& sceneGraph = scene->GetSceneGraph();
        for (const auto& mesh : sceneGraph->GetMeshes())
        {
            if (!mesh->accelStruct)
                continue;
            nvrhi::rt::AccelStructDesc blasDesc = GetMeshBlasDesc(*mesh);
            blasDesc.buildFlags = nvrhi::rt::AccelStructBuildFlags::None;
            for (auto& geometryDesc : blasDesc.bottomLevelGeometries)
                geometryDesc.flags = nvrhi::rt::GeometryFlags::Opaque;
            nvrhi::utils::BuildBottomLevelAccelStruct(commandList, mesh->accelStruct, blasDesc);
        }

        // A TLAS over rebuilt BLASes must be built again before rays trace it (DXR's rule; D3D12 removes the
        // device otherwise): the same TLAS object, so binding sets holding it stay valid.
        std::vector<nvrhi::rt::InstanceDesc> instances;
        for (const auto& instance : sceneGraph->GetMeshInstances())
        {
            const auto& mesh = instance->GetMesh();
            nvrhi::rt::InstanceDesc instanceDesc;
            instanceDesc.bottomLevelAS = mesh->accelStruct;
            instanceDesc.instanceMask = 1;
            instanceDesc.instanceContributionToHitGroupIndex = mesh->geometries[0]->globalGeometryIndex * static_cast<uint32_t>(hitGroupStride);
            dm::affineToColumnMajor(instance->GetNode()->GetLocalToWorldTransformFloat(), instanceDesc.transform);
            instances.push_back(instanceDesc);
        }
        commandList->buildTopLevelAccelStruct(sceneAccelStructs->topLevel, instances.data(), instances.size());
    }

    // The device manager's frame index (Donut's GetFrameIndex): the frames presented so far.
    DONUT_API int Donut_GetFrameIndex(App* app)
    {
        return static_cast<int>(app->deviceManager->GetFrameIndex());
    }

    // NVIDIA DLSS, loading nvngx_dlss.dll from the executable's directory (donut_interop_shared.dll's under
    // the JIT). Null when Donut was built without DONUT_WITH_DLSS, or the device can't create it.
    DONUT_API donut::render::DLSS* Donut_CreateDlss(App* app)
    {
#if DONUT_WITH_DLSS
        App* a = app;
        std::shared_ptr<donut::render::DLSS> dlss = donut::render::DLSS::Create(a->device(), *a->shaderFactory,
            GetExecutablePath().parent_path().generic_string());
        return a->OwnObject(dlss);
#else
        (void)app;
        return nullptr;
#endif
    }

    // Sets DLSS up for inputWidth x inputHeight images upscaled to outputWidth x outputHeight
    // (again whenever the sizes or autoExposure change). autoExposure: DLSS measures the exposure itself (as
    // Streamline creates it without an exposure texture), for Donut_EvaluateDlssTextures, which passes none;
    // patches/Donut-dlss-auto-exposure.patch. Returns non-zero if DLSS is ready to use.
    DONUT_API int Donut_InitDlss(donut::render::DLSS* dlss, int inputWidth, int inputHeight, int outputWidth, int outputHeight, int autoExposure)
    {
#if DONUT_WITH_DLSS
        donut::render::DLSS::InitParameters params;
        params.inputWidth = uint32_t(inputWidth);
        params.inputHeight = uint32_t(inputHeight);
        params.outputWidth = uint32_t(outputWidth);
        params.outputHeight = uint32_t(outputHeight);
        params.useAutoExposure = autoExposure != 0;
        auto* d = dlss;
        d->Init(params);
        return d->IsDlssInitialized() ? 1 : 0;
#else
        (void)dlss; (void)inputWidth; (void)inputHeight; (void)outputWidth; (void)outputHeight; (void)autoExposure;
        return 0;
#endif
    }

    DONUT_API int Donut_IsDlssInitialized(donut::render::DLSS* dlss)
    {
#if DONUT_WITH_DLSS
        return dlss->IsDlssInitialized() ? 1 : 0;
#else
        (void)dlss;
        return 0;
#endif
    }

    // Anti-aliases the targets' HDR color into their resolved color (instead of TAA), from their
    // depth and motion vectors, with the tone mapping pass's exposure. Planar views only.
    DONUT_API void Donut_EvaluateDlss(nvrhi::ICommandList* commandList, donut::render::DLSS* dlss, donut::engine::IView* view, SceneRenderTargets* sceneRenderTargets, donut::render::ToneMappingPass* toneMappingPass)
    {
#if DONUT_WITH_DLSS
        auto* targets = sceneRenderTargets;
        donut::render::DLSS::EvaluateParameters params;
        params.depthTexture = targets->Depth;
        params.motionVectorsTexture = targets->MotionVectors;
        params.inputColorTexture = targets->HdrColor;
        params.outputColorTexture = targets->ResolvedColor;
        params.exposureBuffer = toneMappingPass->GetExposureBuffer();
        dlss->Evaluate(commandList, params,
            *static_cast<donut::engine::PlanarView*>(view));
#else
        (void)commandList; (void)dlss; (void)view; (void)sceneRenderTargets; (void)toneMappingPass;
#endif
    }

    // Donut_EvaluateDlss over textures of an example's own, 1:1 (width x height): inputColor (HDR) into outputColor
    // (a UAV texture of the same size), from depth (reverse-Z) and motionVectors (pixels, previous minus
    // current), with this frame's (jitterX, jitterY) sub-pixel offset of the projection. reset: no history.
    DONUT_API void Donut_EvaluateDlssTextures(nvrhi::ICommandList* commandList, donut::render::DLSS* dlss, nvrhi::ITexture* depth, nvrhi::ITexture* motionVectors, nvrhi::ITexture* inputColor,
        nvrhi::ITexture* outputColor, int width, int height, double jitterX, double jitterY, int reset)
    {
#if DONUT_WITH_DLSS
        donut::render::DLSS::EvaluateParameters params;
        params.depthTexture = depth;
        params.motionVectorsTexture = motionVectors;
        params.inputColorTexture = inputColor;
        params.outputColorTexture = outputColor;
        params.resetHistory = reset != 0;

        donut::engine::PlanarView view;
        view.SetViewport(nvrhi::Viewport(float(width), float(height)));
        view.SetPixelOffset(dm::float2(float(jitterX), float(jitterY)));
        dlss->Evaluate(commandList, params, view);
#else
        (void)commandList; (void)dlss; (void)depth; (void)motionVectors; (void)inputColor; (void)outputColor; (void)width; (void)height;
        (void)jitterX; (void)jitterY; (void)reset;
#endif
    }

#if DONUT_WITH_DLSS_NR
    static void DlssNrDestroyParameters(NVSDK_NGX_Parameter* parameters, bool d3d12)
    {
#if DONUT_WITH_DX12
        if (d3d12)
        {
            NVSDK_NGX_D3D12_DestroyParameters(parameters);
            return;
        }
#endif
        (void)d3d12;
        NVSDK_NGX_VULKAN_DestroyParameters(parameters);
    }
#endif

    // DLSS 5 (DLSS-NR, see DlssNeuralRendering), over the NGX instance of dlss. Null unless built with
    // DONUT_WITH_DLSS_NR, on Vulkan or D3D12, with dlss supported and DLSS-NR available (RTX GPU, recent driver).
    DONUT_API DlssNeuralRendering* Donut_CreateDlssNeuralRendering(App* app, donut::render::DLSS* dlss)
    {
#if DONUT_WITH_DLSS_NR
        App* a = app;
        const nvrhi::GraphicsAPI api = a->device()->getGraphicsAPI();
        const bool d3d12 = api == nvrhi::GraphicsAPI::D3D12;
#if !DONUT_WITH_DX12
        if (d3d12)
            return nullptr;
#endif
        if (!dlss || (api != nvrhi::GraphicsAPI::VULKAN && !d3d12) || !dlss->IsDlssSupported())
            return nullptr;

        NVSDK_NGX_Parameter* parameters = nullptr;
        NVSDK_NGX_Result result = NVSDK_NGX_Result_Fail;
#if DONUT_WITH_DX12
        if (d3d12)
            result = NVSDK_NGX_D3D12_GetCapabilityParameters(&parameters);
        else
#endif
            result = NVSDK_NGX_VULKAN_GetCapabilityParameters(&parameters);
        if (NVSDK_NGX_FAILED(result))
        {
            donut::log::warning("DLSS-NR: cannot get the NGX capability parameters, Result = 0x%08x (%ls)", result, GetNGXResultAsString(result));
            return nullptr;
        }

        int needsUpdatedDriver = 0;
        if (!NVSDK_NGX_FAILED(parameters->Get(NVSDK_NGX_Parameter_DLSSNR_NeedsUpdatedDriver, &needsUpdatedDriver)) && needsUpdatedDriver)
        {
            unsigned int major = 0, minor = 0;
            parameters->Get(NVSDK_NGX_Parameter_DLSSNR_MinDriverVersionMajor, &major);
            parameters->Get(NVSDK_NGX_Parameter_DLSSNR_MinDriverVersionMinor, &minor);
            donut::log::warning("DLSS-NR needs NVIDIA driver %u.%u or newer", major, minor);
            DlssNrDestroyParameters(parameters, d3d12);
            return nullptr;
        }

        int available = 0;
        if (NVSDK_NGX_FAILED(parameters->Get(NVSDK_NGX_Parameter_DLSSNR_Available, &available)) || !available)
        {
            int initResult = NVSDK_NGX_Result_Fail;
            parameters->Get(NVSDK_NGX_Parameter_DLSSNR_FeatureInitResult, &initResult);
            donut::log::warning("DLSS-NR is not available on this system, FeatureInitResult = 0x%08x (%ls)", initResult,
                GetNGXResultAsString(NVSDK_NGX_Result(initResult)));
            DlssNrDestroyParameters(parameters, d3d12);
            return nullptr;
        }

        auto nr = std::make_shared<DlssNeuralRendering>();
        nr->dlss = a->SharedObject<donut::render::DLSS>(dlss);
        nr->device = a->device();
        nr->parameters = parameters;
        nr->d3d12 = d3d12;
        // Not immediate: Init runs while the frame's command list is open (as Donut's DLSS, patched).
        nr->featureCommandList = nr->device->createCommandList(nvrhi::CommandListParameters().setEnableImmediateExecution(false));
        return a->OwnObject(nr);
#else
        (void)app; (void)dlss;
        return nullptr;
#endif
    }

    // Sets DLSS-NR up for width x height images (again whenever the size changes). Non-zero if ready.
    DONUT_API int Donut_InitDlssNeuralRendering(DlssNeuralRendering* dlssNeuralRendering, int width, int height)
    {
#if DONUT_WITH_DLSS_NR
        auto* nr = dlssNeuralRendering;
        if (nr->feature && nr->width == uint32_t(width) && nr->height == uint32_t(height))
            return 1;
        nr->ReleaseFeature();
        nr->width = uint32_t(width);
        nr->height = uint32_t(height);
        nr->evaluateFailed = false;

        nvrhi::TextureDesc desc;
        desc.width = nr->width;
        desc.height = nr->height;
        desc.format = nvrhi::Format::RGBA8_UNORM;
        desc.keepInitialState = true;
        desc.initialState = nvrhi::ResourceStates::ShaderResource;
        desc.debugName = "DlssNrInput";
        nr->input = nr->device->createTexture(desc);
        desc.isUAV = true;
        desc.initialState = nvrhi::ResourceStates::UnorderedAccess;
        desc.debugName = "DlssNrOutput";
        nr->output = nr->device->createTexture(desc);

        nr->featureCommandList->open();

        // Preset B, the lightweight network, as RTX Remix (independent of the Style, the model).
        NVSDK_NGX_Parameter_SetI(nr->parameters, NVSDK_NGX_Parameter_DLSSNR_Hint_Render_Preset, NVSDK_NGX_DLSSNR_Hint_Render_Preset_B);
        NVSDK_NGX_DLSSNR_Create_Params createParams = {};
        createParams.Width = nr->width;
        createParams.Height = nr->height;
        NVSDK_NGX_Result result = NVSDK_NGX_Result_Fail;
#if DONUT_WITH_DX12
        if (nr->d3d12)
        {
            // What NGX_VULKAN_CREATE_DLSSNR_EXT1 sets, with D3D12's node masks.
            ID3D12GraphicsCommandList* d3dCommandList = nr->featureCommandList->getNativeObject(nvrhi::ObjectTypes::D3D12_GraphicsCommandList);
            NVSDK_NGX_Parameter_SetUI(nr->parameters, NVSDK_NGX_Parameter_CreationNodeMask, 1u);
            NVSDK_NGX_Parameter_SetUI(nr->parameters, NVSDK_NGX_Parameter_VisibilityNodeMask, 1u);
            NVSDK_NGX_Parameter_SetUI(nr->parameters, NVSDK_NGX_Parameter_DLSSNR_Width, createParams.Width);
            NVSDK_NGX_Parameter_SetUI(nr->parameters, NVSDK_NGX_Parameter_DLSSNR_Height, createParams.Height);
            result = NVSDK_NGX_D3D12_CreateFeature(d3dCommandList, NVSDK_NGX_Feature_DLSSNR, nr->parameters, &nr->feature);
        }
        else
#endif
        {
            VkCommandBuffer vkCommandBuffer = nr->featureCommandList->getNativeObject(nvrhi::ObjectTypes::VK_CommandBuffer);
            VkDevice vkDevice = nr->device->getNativeObject(nvrhi::ObjectTypes::VK_Device);
            result = NGX_VULKAN_CREATE_DLSSNR_EXT1(vkDevice, vkCommandBuffer, 1, 1,
                &nr->feature, nr->parameters, &createParams);
        }

        nr->featureCommandList->close();
        nr->device->executeCommandList(nr->featureCommandList);

        if (NVSDK_NGX_FAILED(result))
        {
            donut::log::warning("Failed to create the DLSS-NR feature, Result = 0x%08x (%ls)", result, GetNGXResultAsString(result));
            nr->feature = nullptr;
            return 0;
        }
        return 1;
#else
        (void)dlssNeuralRendering; (void)width; (void)height;
        return 0;
#endif
    }

    DONUT_API int Donut_IsDlssNeuralRenderingInitialized(DlssNeuralRendering* dlssNeuralRendering)
    {
#if DONUT_WITH_DLSS_NR
        return dlssNeuralRendering->feature && !dlssNeuralRendering->evaluateFailed ? 1 : 0;
#else
        (void)dlssNeuralRendering;
        return 0;
#endif
    }

#if DONUT_WITH_DLSS_NR || (DONUT_WITH_DLSS_RR && DONUT_WITH_VULKAN)
    // As DLSS_VK::FillTextureResource (DLSS-NR's and DLSS-RR's Vulkan resources).
    static NVSDK_NGX_Resource_VK DlssNrTextureResource(nvrhi::ITexture* texture)
    {
        const nvrhi::TextureDesc& desc = texture->getDesc();
        NVSDK_NGX_Resource_VK resource = {};
        resource.ReadWrite = desc.isUAV;
        resource.Type = NVSDK_NGX_RESOURCE_VK_TYPE_VK_IMAGEVIEW;
        auto& viewInfo = resource.Resource.ImageViewInfo;
        viewInfo.Image = texture->getNativeObject(nvrhi::ObjectTypes::VK_Image);
        viewInfo.ImageView = texture->getNativeView(nvrhi::ObjectTypes::VK_ImageView);
        viewInfo.Format = VkFormat(nvrhi::vulkan::convertFormat(desc.format));
        viewInfo.Width = desc.width;
        viewInfo.Height = desc.height;
        viewInfo.SubresourceRange.aspectMask = VK_IMAGE_ASPECT_COLOR_BIT;
        viewInfo.SubresourceRange.baseArrayLayer = 0;
        viewInfo.SubresourceRange.layerCount = 1;
        viewInfo.SubresourceRange.baseMipLevel = 0;
        viewInfo.SubresourceRange.levelCount = 1;
        return resource;
    }
#endif

#if DONUT_WITH_DLSS_NR
    // Runs DLSS-NR over ldrColor, in place (after tone mapping), guided by depth (reverse-Z when
    // depthInverted) and motionVectors (pixels, previous minus current): single-sample textures, ldrColor of the
    // size DLSS-NR was initialized for, the guides of it or of the render size (DLSS upscaling). (jitterX, jitterY): this frame's sub-pixel offset of the projection.
    // model: 0..2 (models A, B, C); the strengths 0..1. reset: no history (camera cut, first frame).
    static void DlssNrEvaluate(nvrhi::ICommandList* commandList, DlssNeuralRendering* nr, nvrhi::ITexture* ldrColor, nvrhi::ITexture* depthTexture, nvrhi::ITexture* motionVectorsTexture,
        float jitterX, float jitterY, int depthInverted, double intensity, double toneStrength, double structureStrength, int model, int useAutoMask, double skinStructureStrength, int reset)
    {
        if (!nr->feature || nr->evaluateFailed)
            return;

        commandList->beginMarker("DLSS-NR");

        // The guides may be of the render size, below the image's (DLSS upscaling): as RTX Remix, their own sizes.
        const NVSDK_NGX_Dimensions depthSize = { depthTexture->getDesc().width, depthTexture->getDesc().height };
        const NVSDK_NGX_Dimensions motionVectorsSize = { motionVectorsTexture->getDesc().width, motionVectorsTexture->getDesc().height };

        commandList->copyTexture(nr->input, nvrhi::TextureSlice(), ldrColor, nvrhi::TextureSlice());

        commandList->setTextureState(nr->input, nvrhi::AllSubresources, nvrhi::ResourceStates::ShaderResource);
        commandList->setTextureState(nr->output, nvrhi::AllSubresources, nvrhi::ResourceStates::UnorderedAccess);
        commandList->setTextureState(depthTexture, nvrhi::AllSubresources, nvrhi::ResourceStates::ShaderResource);
        commandList->setTextureState(motionVectorsTexture, nvrhi::AllSubresources, nvrhi::ResourceStates::ShaderResource);
        commandList->commitBarriers();

        NVSDK_NGX_Result result = NVSDK_NGX_Result_Fail;
#if DONUT_WITH_DX12
        if (nr->d3d12)
        {
            // What NGX_VULKAN_EVALUATE_DLSSNR_EXT sets for the Vulkan helper's parameters above, with D3D12 resources.
            NVSDK_NGX_Parameter* p = nr->parameters;
            auto resource = [](nvrhi::ITexture* texture) { return static_cast<ID3D12Resource*>(texture->getNativeObject(nvrhi::ObjectTypes::D3D12_Resource).pointer); };
            NVSDK_NGX_Parameter_SetD3d12Resource(p, NVSDK_NGX_Parameter_DLSSNR_Color, resource(nr->input));
            NVSDK_NGX_Parameter_SetD3d12Resource(p, NVSDK_NGX_Parameter_DLSSNR_Output, resource(nr->output));
            NVSDK_NGX_Parameter_SetD3d12Resource(p, NVSDK_NGX_Parameter_DLSSNR_Depth, resource(depthTexture));
            NVSDK_NGX_Parameter_SetD3d12Resource(p, NVSDK_NGX_Parameter_DLSSNR_MVec, resource(motionVectorsTexture));
            NVSDK_NGX_Parameter_SetD3d12Resource(p, NVSDK_NGX_Parameter_DLSSNR_Backbuffer, nullptr);
            NVSDK_NGX_Parameter_SetD3d12Resource(p, NVSDK_NGX_Parameter_DLSSNR_BidirectionalDistortionField, nullptr);
            NVSDK_NGX_Parameter_SetD3d12Resource(p, NVSDK_NGX_Parameter_DLSSNR_ControlMask, nullptr);
            NVSDK_NGX_Parameter_SetD3d12Resource(p, NVSDK_NGX_Parameter_DLSSNR_UI, nullptr);
            NVSDK_NGX_Parameter_SetD3d12Resource(p, NVSDK_NGX_Parameter_DLSSNR_UIAlpha, nullptr);
            NVSDK_NGX_Parameter_SetF(p, NVSDK_NGX_Parameter_DLSSNR_LocalToneStrength, float(toneStrength));
            NVSDK_NGX_Parameter_SetF(p, NVSDK_NGX_Parameter_DLSSNR_LocalStructureStrength, float(structureStrength));
            NVSDK_NGX_Parameter_SetUI(p, NVSDK_NGX_Parameter_DLSSNR_Style, unsigned(model));
            NVSDK_NGX_Parameter_SetI(p, NVSDK_NGX_Parameter_DLSSNR_UseAutoMask, useAutoMask);
            NVSDK_NGX_Parameter_SetI(p, NVSDK_NGX_Parameter_DLSSNR_MaskBlendMode,
                int(useAutoMask ? NVSDK_NGX_DLSSNR_Mask_Blend_Mode_Min : NVSDK_NGX_DLSSNR_Mask_Blend_Mode_None));
            NVSDK_NGX_Parameter_SetF(p, NVSDK_NGX_Parameter_DLSSNR_SkinStructureStrength, useAutoMask ? float(skinStructureStrength) : 0.f);
            NVSDK_NGX_Parameter_SetI(p, NVSDK_NGX_Parameter_DLSSNR_Reset, reset);
            NVSDK_NGX_Parameter_SetI(p, NVSDK_NGX_Parameter_DLSSNR_DepthInverted, depthInverted);
            NVSDK_NGX_Parameter_SetI(p, NVSDK_NGX_Parameter_DLSSNR_Enabled, 1);
            NVSDK_NGX_Parameter_SetI(p, NVSDK_NGX_Parameter_DLSSNR_UICorrection, 0);
            NVSDK_NGX_Parameter_SetF(p, NVSDK_NGX_Parameter_DLSSNR_Intensity, float(intensity));
            NVSDK_NGX_Parameter_SetF(p, NVSDK_NGX_Parameter_DLSSNR_MVecScaleX, 1.f);
            NVSDK_NGX_Parameter_SetF(p, NVSDK_NGX_Parameter_DLSSNR_MVecScaleY, 1.f);
            NVSDK_NGX_Parameter_SetUI(p, NVSDK_NGX_Parameter_DLSSNR_ColorSubrectWidth, nr->width);
            NVSDK_NGX_Parameter_SetUI(p, NVSDK_NGX_Parameter_DLSSNR_ColorSubrectHeight, nr->height);
            NVSDK_NGX_Parameter_SetUI(p, NVSDK_NGX_Parameter_DLSSNR_OutputSubrectWidth, nr->width);
            NVSDK_NGX_Parameter_SetUI(p, NVSDK_NGX_Parameter_DLSSNR_OutputSubrectHeight, nr->height);
            NVSDK_NGX_Parameter_SetUI(p, NVSDK_NGX_Parameter_DLSSNR_DepthSubrectWidth, depthSize.Width);
            NVSDK_NGX_Parameter_SetUI(p, NVSDK_NGX_Parameter_DLSSNR_DepthSubrectHeight, depthSize.Height);
            NVSDK_NGX_Parameter_SetUI(p, NVSDK_NGX_Parameter_DLSSNR_MVecSubrectWidth, motionVectorsSize.Width);
            NVSDK_NGX_Parameter_SetUI(p, NVSDK_NGX_Parameter_DLSSNR_MVecSubrectHeight, motionVectorsSize.Height);
            NVSDK_NGX_Parameter_SetF(nr->parameters, NVSDK_NGX_Parameter_Jitter_Offset_X, jitterX);
            NVSDK_NGX_Parameter_SetF(nr->parameters, NVSDK_NGX_Parameter_Jitter_Offset_Y, jitterY);

            ID3D12GraphicsCommandList* d3dCommandList = commandList->getNativeObject(nvrhi::ObjectTypes::D3D12_GraphicsCommandList);
            result = NVSDK_NGX_D3D12_EvaluateFeature_C(d3dCommandList, nr->feature, nr->parameters, nullptr);
        }
        else
#endif
        {
            NVSDK_NGX_Resource_VK colorResource = DlssNrTextureResource(nr->input);
            NVSDK_NGX_Resource_VK outputResource = DlssNrTextureResource(nr->output);
            NVSDK_NGX_Resource_VK depthResource = DlssNrTextureResource(depthTexture);
            NVSDK_NGX_Resource_VK motionVectorsResource = DlssNrTextureResource(motionVectorsTexture);

            const NVSDK_NGX_Dimensions size = { nr->width, nr->height };
            NVSDK_NGX_VK_DLSSNR_Eval_Params params = {};
            params.pInColor = &colorResource;
            params.pInOutput = &outputResource;
            params.pInDepth = &depthResource;
            params.pInMVec = &motionVectorsResource;
            params.InEnabled = 1;
            params.InReset = reset;
            params.InDepthInverted = depthInverted;
            params.InIntensity = float(intensity);
            params.InLocalToneStrength = float(toneStrength);
            params.InLocalStructureStrength = float(structureStrength);
            params.InStyle = unsigned(model);
            params.InUseAutoMask = useAutoMask;
            params.InMaskBlendMode = useAutoMask ? NVSDK_NGX_DLSSNR_Mask_Blend_Mode_Min : NVSDK_NGX_DLSSNR_Mask_Blend_Mode_None;
            params.InSkinStructureStrength = useAutoMask ? float(skinStructureStrength) : 0.f;
            // Donut's motion vectors are in pixels, as DLSS takes them.
            params.InMVecScaleX = 1.f;
            params.InMVecScaleY = 1.f;
            params.InColorSubrectSize = size;
            params.InOutputSubrectSize = size;
            params.InDepthSubrectSize = depthSize;
            params.InMVecSubrectSize = motionVectorsSize;

            NVSDK_NGX_Parameter_SetF(nr->parameters, NVSDK_NGX_Parameter_Jitter_Offset_X, jitterX);
            NVSDK_NGX_Parameter_SetF(nr->parameters, NVSDK_NGX_Parameter_Jitter_Offset_Y, jitterY);

            VkCommandBuffer vkCommandBuffer = commandList->getNativeObject(nvrhi::ObjectTypes::VK_CommandBuffer);
            result = NGX_VULKAN_EVALUATE_DLSSNR_EXT(vkCommandBuffer, nr->feature, nr->parameters, &params);
        }

        // NGX changed the API's state behind NVRHI's back.
        commandList->clearState();

        if (NVSDK_NGX_FAILED(result))
        {
            // Not again (Donut_IsDlssNeuralRenderingInitialized then returns 0): the image stays as it was.
            donut::log::warning("Failed to evaluate DLSS-NR, Result = 0x%08x (%ls)", result, GetNGXResultAsString(result));
            nr->evaluateFailed = true;
        }
        else
        {
            commandList->copyTexture(ldrColor, nvrhi::TextureSlice(), nr->output, nvrhi::TextureSlice());
        }

        commandList->endMarker();
    }
#endif

    // DlssNrEvaluate over the targets' LdrColor, Depth and MotionVectors (the TAA and DLSS modes), jittered as view.
    DONUT_API void Donut_EvaluateDlssNeuralRendering(nvrhi::ICommandList* commandList, DlssNeuralRendering* dlssNeuralRendering, donut::engine::IView* view, SceneRenderTargets* sceneRenderTargets,
        double intensity, double toneStrength, double structureStrength, int model, int useAutoMask, double skinStructureStrength, int reset)
    {
#if DONUT_WITH_DLSS_NR
        auto* targets = sceneRenderTargets;
        const auto* planarView = static_cast<donut::engine::PlanarView*>(view);
        DlssNrEvaluate(commandList, dlssNeuralRendering, targets->LdrColor, targets->Depth, targets->MotionVectors,
            planarView->GetPixelOffset().x, planarView->GetPixelOffset().y, 1, intensity, toneStrength, structureStrength, model, useAutoMask,
            skinStructureStrength, reset);
#else
        (void)commandList; (void)dlssNeuralRendering; (void)view; (void)sceneRenderTargets; (void)intensity; (void)toneStrength;
        (void)structureStrength; (void)model; (void)useAutoMask; (void)skinStructureStrength; (void)reset;
#endif
    }

    // Donut_EvaluateDlssNeuralRendering over textures of an example's own (not Donut's scene targets): ldrColor
    // (gamma-encoded, RGBA8 / SRGBA8), depth (R16/R32 float, reverse-Z if depthInverted), motionVectors (RG float,
    // pixels, previous minus current), the frame's jitter.
    DONUT_API void Donut_EvaluateDlssNeuralRenderingTextures(nvrhi::ICommandList* commandList, DlssNeuralRendering* dlssNeuralRendering, nvrhi::ITexture* ldrColor, nvrhi::ITexture* depth,
        nvrhi::ITexture* motionVectors, double jitterX, double jitterY, int depthInverted, double intensity, double toneStrength, double structureStrength, int model, int useAutoMask,
        double skinStructureStrength, int reset)
    {
#if DONUT_WITH_DLSS_NR
        DlssNrEvaluate(commandList, dlssNeuralRendering, ldrColor, depth, motionVectors, float(jitterX), float(jitterY), depthInverted, intensity,
            toneStrength, structureStrength, model, useAutoMask, skinStructureStrength, reset);
#else
        (void)commandList; (void)dlssNeuralRendering; (void)ldrColor; (void)depth; (void)motionVectors; (void)jitterX; (void)jitterY;
        (void)depthInverted; (void)intensity; (void)toneStrength; (void)structureStrength; (void)model; (void)useAutoMask;
        (void)skinStructureStrength; (void)reset;
#endif
    }

#if DONUT_WITH_DLSS_RR
    // NGX capability parameters of the device's API (destroyed with DlssRrDestroyParameters); null on failure.
    static NVSDK_NGX_Parameter* DlssRrGetParameters(bool d3d12)
    {
        NVSDK_NGX_Parameter* parameters = nullptr;
        NVSDK_NGX_Result result = NVSDK_NGX_Result_Fail;
#if DONUT_WITH_DX12
        if (d3d12)
            result = NVSDK_NGX_D3D12_GetCapabilityParameters(&parameters);
#endif
#if DONUT_WITH_VULKAN
        if (!d3d12)
            result = NVSDK_NGX_VULKAN_GetCapabilityParameters(&parameters);
#endif
        if (NVSDK_NGX_FAILED(result))
        {
            donut::log::warning("DLSS: cannot get the NGX capability parameters, Result = 0x%08x (%ls)", result, GetNGXResultAsString(result));
            return nullptr;
        }
        return parameters;
    }

    static void DlssRrDestroyParameters(NVSDK_NGX_Parameter* parameters, bool d3d12)
    {
#if DONUT_WITH_DX12
        if (d3d12)
            NVSDK_NGX_D3D12_DestroyParameters(parameters);
#endif
#if DONUT_WITH_VULKAN
        if (!d3d12)
            NVSDK_NGX_VULKAN_DestroyParameters(parameters);
#endif
    }

    DlssRayReconstruction::~DlssRayReconstruction()
    {
        ReleaseFeature();
        if (parameters)
            DlssRrDestroyParameters(parameters, d3d12);
    }

    // Whether app's API is one NGX is driven on here (D3D12 or Vulkan), and which.
    static bool DlssRrApi(App* app, bool& d3d12)
    {
        const nvrhi::GraphicsAPI api = app->device()->getGraphicsAPI();
        d3d12 = api == nvrhi::GraphicsAPI::D3D12;
#if !DONUT_WITH_DX12
        if (d3d12)
            return false;
#endif
#if !DONUT_WITH_VULKAN
        if (api == nvrhi::GraphicsAPI::VULKAN)
            return false;
#endif
        return d3d12 || api == nvrhi::GraphicsAPI::VULKAN;
    }
#endif

    // DLSS's render size for an outputWidth x outputHeight image at a quality (NVSDK_NGX_PerfQuality_Value: 0
    // performance, 1 balanced, 2 quality, 3 ultra performance, 4 ultra quality, 5 DLAA), as NGX recommends it (the
    // DLSS SDK's NGX_DLSS_GET_OPTIMAL_SETTINGS, which Streamline's QueryDLSSOptimalSettings is; NVIDIA's RTX Path
    // Tracing sample sizes DLSS-RR by it too): width | height << 16, or 0 without DLSS (dlss: its NGX instance).
    DONUT_API int Donut_GetDlssOptimalRenderSize(App* app, donut::render::DLSS* dlss, int outputWidth, int outputHeight, int quality)
    {
#if DONUT_WITH_DLSS_RR
        bool d3d12 = false;
        if (!dlss || !dlss->IsDlssSupported() || !DlssRrApi(app, d3d12))
            return 0;
        NVSDK_NGX_Parameter* parameters = DlssRrGetParameters(d3d12);
        if (!parameters)
            return 0;
        unsigned int width = 0, height = 0, maxWidth = 0, maxHeight = 0, minWidth = 0, minHeight = 0;
        float sharpness = 0.f;
        const NVSDK_NGX_Result result = NGX_DLSS_GET_OPTIMAL_SETTINGS(parameters, unsigned(outputWidth), unsigned(outputHeight),
            NVSDK_NGX_PerfQuality_Value(quality), &width, &height, &maxWidth, &maxHeight, &minWidth, &minHeight, &sharpness);
        DlssRrDestroyParameters(parameters, d3d12);
        if (NVSDK_NGX_FAILED(result) || width == 0 || height == 0)
            return 0;
        return int(width | (height << 16));
#else
        (void)app; (void)dlss; (void)outputWidth; (void)outputHeight; (void)quality;
        return 0;
#endif
    }

    // DLSS-RR (see DlssRayReconstruction) over the NGX instance of dlss. Null unless built with DONUT_WITH_DLSS, on
    // Vulkan or D3D12, with dlss supported and DLSS-RR available (RTX GPU, nvngx_dlssd.dll beside the executable).
    DONUT_API DlssRayReconstruction* Donut_CreateDlssRayReconstruction(App* app, donut::render::DLSS* dlss)
    {
#if DONUT_WITH_DLSS_RR
        App* a = app;
        bool d3d12 = false;
        if (!dlss || !dlss->IsDlssSupported() || !DlssRrApi(a, d3d12))
            return nullptr;
        NVSDK_NGX_Parameter* parameters = DlssRrGetParameters(d3d12);
        if (!parameters)
            return nullptr;

        int needsUpdatedDriver = 0;
        if (!NVSDK_NGX_FAILED(parameters->Get(NVSDK_NGX_Parameter_SuperSamplingDenoising_NeedsUpdatedDriver, &needsUpdatedDriver)) && needsUpdatedDriver)
        {
            unsigned int major = 0, minor = 0;
            parameters->Get(NVSDK_NGX_Parameter_SuperSamplingDenoising_MinDriverVersionMajor, &major);
            parameters->Get(NVSDK_NGX_Parameter_SuperSamplingDenoising_MinDriverVersionMinor, &minor);
            donut::log::warning("DLSS-RR needs NVIDIA driver %u.%u or newer", major, minor);
            DlssRrDestroyParameters(parameters, d3d12);
            return nullptr;
        }
        int available = 0;
        if (NVSDK_NGX_FAILED(parameters->Get(NVSDK_NGX_Parameter_SuperSamplingDenoising_Available, &available)) || !available)
        {
            int initResult = NVSDK_NGX_Result_Fail;
            parameters->Get(NVSDK_NGX_Parameter_SuperSamplingDenoising_FeatureInitResult, &initResult);
            donut::log::warning("DLSS-RR is not available on this system, FeatureInitResult = 0x%08x (%ls)", initResult,
                GetNGXResultAsString(NVSDK_NGX_Result(initResult)));
            DlssRrDestroyParameters(parameters, d3d12);
            return nullptr;
        }

        auto rr = std::make_shared<DlssRayReconstruction>();
        rr->dlss = a->SharedObject<donut::render::DLSS>(dlss);
        rr->device = a->device();
        rr->parameters = parameters;
        rr->d3d12 = d3d12;
        // Not immediate: Init may run while the frame's command list is open (as Donut's DLSS, patched).
        rr->featureCommandList = rr->device->createCommandList(nvrhi::CommandListParameters().setEnableImmediateExecution(false));
        return a->OwnObject(rr);
#else
        (void)app; (void)dlss;
        return nullptr;
#endif
    }

    // Sets DLSS-RR up for renderWidth x renderHeight frames into outputWidth x outputHeight ones at a quality (as
    // Donut_GetDlssOptimalRenderSize's), with a render preset (NVSDK_NGX_RayReconstruction_Hint_Render_Preset: 0 the
    // default, 4 D, 5 E, 6 F) for every quality; again whenever one of them changes. Non-zero if ready. The feature
    // is sl.dlss_d's: HDR color, render-size motion vectors, reverse-Z depth, roughness packed in normals.w.
    DONUT_API int Donut_InitDlssRayReconstruction(DlssRayReconstruction* dlssRayReconstruction, int renderWidth, int renderHeight, int outputWidth,
        int outputHeight, int quality, int preset)
    {
#if DONUT_WITH_DLSS_RR
        auto* rr = dlssRayReconstruction;
        if (rr->feature && rr->renderWidth == uint32_t(renderWidth) && rr->renderHeight == uint32_t(renderHeight) &&
            rr->outputWidth == uint32_t(outputWidth) && rr->outputHeight == uint32_t(outputHeight) && rr->quality == quality &&
            rr->preset == preset)
            return 1;
        rr->ReleaseFeature();
        rr->renderWidth = uint32_t(renderWidth);
        rr->renderHeight = uint32_t(renderHeight);
        rr->outputWidth = uint32_t(outputWidth);
        rr->outputHeight = uint32_t(outputHeight);
        rr->quality = quality;
        rr->preset = preset;
        rr->evaluateFailed = false;

        NVSDK_NGX_Parameter* p = rr->parameters;
        const char* presets[] = {
            NVSDK_NGX_Parameter_RayReconstruction_Hint_Render_Preset_DLAA, NVSDK_NGX_Parameter_RayReconstruction_Hint_Render_Preset_Quality,
            NVSDK_NGX_Parameter_RayReconstruction_Hint_Render_Preset_Balanced, NVSDK_NGX_Parameter_RayReconstruction_Hint_Render_Preset_Performance,
            NVSDK_NGX_Parameter_RayReconstruction_Hint_Render_Preset_UltraPerformance, NVSDK_NGX_Parameter_RayReconstruction_Hint_Render_Preset_UltraQuality };
        for (const char* name : presets)
            NVSDK_NGX_Parameter_SetUI(p, name, unsigned(preset));
        NVSDK_NGX_Parameter_SetI(p, NVSDK_NGX_Parameter_FreeMemOnReleaseFeature, 1);

        // Created for DLSS-RR's own optimal render size of the quality (as sl.dlss_d), which the frames' size
        // (renderWidth x renderHeight, the subrect at evaluation) may differ from: the quality mode's 3/4 override.
        // (The SDK has that query in its D3D helper header only.)
        unsigned int createWidth = 0, createHeight = 0;
#if DONUT_WITH_DX12
        unsigned int maxWidth = 0, maxHeight = 0, minWidth = 0, minHeight = 0;
        float sharpness = 0.f;
        if (NVSDK_NGX_FAILED(NGX_DLSSD_GET_OPTIMAL_SETTINGS(p, rr->outputWidth, rr->outputHeight, NVSDK_NGX_PerfQuality_Value(quality),
            &createWidth, &createHeight, &maxWidth, &maxHeight, &minWidth, &minHeight, &sharpness)))
            createWidth = createHeight = 0;
#endif
        if (createWidth == 0 || createHeight == 0)
        {
            createWidth = rr->renderWidth;
            createHeight = rr->renderHeight;
        }

        NVSDK_NGX_DLSSD_Create_Params createParams = {};
        createParams.InDenoiseMode = NVSDK_NGX_DLSS_Denoise_Mode_DLUnified;
        createParams.InRoughnessMode = NVSDK_NGX_DLSS_Roughness_Mode_Packed;
        createParams.InUseHWDepth = NVSDK_NGX_DLSS_Depth_Type_HW;
        createParams.InWidth = createWidth;
        createParams.InHeight = createHeight;
        createParams.InTargetWidth = rr->outputWidth;
        createParams.InTargetHeight = rr->outputHeight;
        createParams.InPerfQualityValue = NVSDK_NGX_PerfQuality_Value(quality);
        createParams.InFeatureCreateFlags = NVSDK_NGX_DLSS_Feature_Flags_MVLowRes | NVSDK_NGX_DLSS_Feature_Flags_IsHDR |
            NVSDK_NGX_DLSS_Feature_Flags_DepthInverted;

        rr->featureCommandList->open();
        NVSDK_NGX_Result result = NVSDK_NGX_Result_Fail;
#if DONUT_WITH_DX12
        if (rr->d3d12)
        {
            ID3D12GraphicsCommandList* d3dCommandList = rr->featureCommandList->getNativeObject(nvrhi::ObjectTypes::D3D12_GraphicsCommandList);
            result = NGX_D3D12_CREATE_DLSSD_EXT(d3dCommandList, 1, 1, &rr->feature, p, &createParams);
        }
#endif
#if DONUT_WITH_VULKAN
        if (!rr->d3d12)
        {
            VkCommandBuffer vkCommandBuffer = rr->featureCommandList->getNativeObject(nvrhi::ObjectTypes::VK_CommandBuffer);
            VkDevice vkDevice = rr->device->getNativeObject(nvrhi::ObjectTypes::VK_Device);
            result = NGX_VULKAN_CREATE_DLSSD_EXT1(vkDevice, vkCommandBuffer, 1, 1, &rr->feature, p, &createParams);
        }
#endif
        rr->featureCommandList->close();
        rr->device->executeCommandList(rr->featureCommandList);

        if (NVSDK_NGX_FAILED(result))
        {
            donut::log::warning("Failed to create the DLSS-RR feature, Result = 0x%08x (%ls)", result, GetNGXResultAsString(result));
            rr->feature = nullptr;
            return 0;
        }
        return 1;
#else
        (void)dlssRayReconstruction; (void)renderWidth; (void)renderHeight; (void)outputWidth; (void)outputHeight; (void)quality; (void)preset;
        return 0;
#endif
    }

    DONUT_API int Donut_IsDlssRayReconstructionInitialized(DlssRayReconstruction* dlssRayReconstruction)
    {
#if DONUT_WITH_DLSS_RR
        return dlssRayReconstruction->feature && !dlssRayReconstruction->evaluateFailed ? 1 : 0;
#else
        (void)dlssRayReconstruction;
        return 0;
#endif
    }

    // Denoises, anti-aliases and upscales color (HDR radiance, the render size) into output (a UAV texture of the
    // output size), guided by depth (reverse-Z), motionVectors (pixels, previous minus current), diffuseAlbedo,
    // specularAlbedo, normalRoughness (normals, roughness in .w) and specularMotionVectors (all of the render size),
    // the view's worldToView and unjittered viewToClip matrices (Donut's float4x4: row-major, row vectors, as
    // Streamline takes them), and this frame's (jitterX, jitterY) in render pixels. reset: no history.
    DONUT_API void Donut_EvaluateDlssRayReconstruction(nvrhi::ICommandList* commandList, DlssRayReconstruction* dlssRayReconstruction, nvrhi::ITexture* color,
        nvrhi::ITexture* output, nvrhi::ITexture* depth, nvrhi::ITexture* motionVectors, nvrhi::ITexture* diffuseAlbedo, nvrhi::ITexture* specularAlbedo,
        nvrhi::ITexture* normalRoughness, nvrhi::ITexture* specularMotionVectors, const float* worldToView, const float* viewToClip, double jitterX,
        double jitterY, int reset)
    {
#if DONUT_WITH_DLSS_RR
        auto* rr = dlssRayReconstruction;
        if (!rr->feature || rr->evaluateFailed)
            return;

        commandList->beginMarker("DLSS-RR");
        nvrhi::ITexture* inputs[] = { color, depth, motionVectors, diffuseAlbedo, specularAlbedo, normalRoughness, specularMotionVectors };
        for (nvrhi::ITexture* input : inputs)
            commandList->setTextureState(input, nvrhi::AllSubresources, nvrhi::ResourceStates::ShaderResource);
        commandList->setTextureState(output, nvrhi::AllSubresources, nvrhi::ResourceStates::UnorderedAccess);
        commandList->commitBarriers();

        // The helpers take non-const matrices.
        float worldToViewMatrix[16];
        float viewToClipMatrix[16];
        std::memcpy(worldToViewMatrix, worldToView, sizeof(worldToViewMatrix));
        std::memcpy(viewToClipMatrix, viewToClip, sizeof(viewToClipMatrix));
        const NVSDK_NGX_Dimensions renderSize = { rr->renderWidth, rr->renderHeight };

        NVSDK_NGX_Result result = NVSDK_NGX_Result_Fail;
#if DONUT_WITH_DX12
        if (rr->d3d12)
        {
            auto resource = [](nvrhi::ITexture* texture) { return static_cast<ID3D12Resource*>(texture->getNativeObject(nvrhi::ObjectTypes::D3D12_Resource).pointer); };
            NVSDK_NGX_D3D12_DLSSD_Eval_Params params = {};
            params.pInColor = resource(color);
            params.pInOutput = resource(output);
            params.pInDepth = resource(depth);
            params.pInMotionVectors = resource(motionVectors);
            params.pInDiffuseAlbedo = resource(diffuseAlbedo);
            params.pInSpecularAlbedo = resource(specularAlbedo);
            params.pInNormals = resource(normalRoughness);
            params.pInRoughness = resource(normalRoughness);
            params.pInMotionVectorsReflections = resource(specularMotionVectors);
            params.InJitterOffsetX = float(jitterX);
            params.InJitterOffsetY = float(jitterY);
            params.InRenderSubrectDimensions = renderSize;
            params.InReset = reset;
            params.InMVScaleX = 1.f;
            params.InMVScaleY = 1.f;
            params.InPreExposure = 1.f;
            params.InExposureScale = 1.f;
            params.pInWorldToViewMatrix = worldToViewMatrix;
            params.pInViewToClipMatrix = viewToClipMatrix;
            ID3D12GraphicsCommandList* d3dCommandList = commandList->getNativeObject(nvrhi::ObjectTypes::D3D12_GraphicsCommandList);
            result = NGX_D3D12_EVALUATE_DLSSD_EXT(d3dCommandList, rr->feature, rr->parameters, &params);
        }
#endif
#if DONUT_WITH_VULKAN
        if (!rr->d3d12)
        {
            NVSDK_NGX_Resource_VK colorResource = DlssNrTextureResource(color);
            NVSDK_NGX_Resource_VK outputResource = DlssNrTextureResource(output);
            NVSDK_NGX_Resource_VK depthResource = DlssNrTextureResource(depth);
            NVSDK_NGX_Resource_VK motionVectorsResource = DlssNrTextureResource(motionVectors);
            NVSDK_NGX_Resource_VK diffuseAlbedoResource = DlssNrTextureResource(diffuseAlbedo);
            NVSDK_NGX_Resource_VK specularAlbedoResource = DlssNrTextureResource(specularAlbedo);
            NVSDK_NGX_Resource_VK normalRoughnessResource = DlssNrTextureResource(normalRoughness);
            NVSDK_NGX_Resource_VK specularMotionVectorsResource = DlssNrTextureResource(specularMotionVectors);
            NVSDK_NGX_VK_DLSSD_Eval_Params params = {};
            params.pInColor = &colorResource;
            params.pInOutput = &outputResource;
            params.pInDepth = &depthResource;
            params.pInMotionVectors = &motionVectorsResource;
            params.pInDiffuseAlbedo = &diffuseAlbedoResource;
            params.pInSpecularAlbedo = &specularAlbedoResource;
            params.pInNormals = &normalRoughnessResource;
            params.pInRoughness = &normalRoughnessResource;
            params.pInMotionVectorsReflections = &specularMotionVectorsResource;
            params.InJitterOffsetX = float(jitterX);
            params.InJitterOffsetY = float(jitterY);
            params.InRenderSubrectDimensions = renderSize;
            params.InReset = reset;
            params.InMVScaleX = 1.f;
            params.InMVScaleY = 1.f;
            params.InPreExposure = 1.f;
            params.InExposureScale = 1.f;
            params.pInWorldToViewMatrix = worldToViewMatrix;
            params.pInViewToClipMatrix = viewToClipMatrix;
            VkCommandBuffer vkCommandBuffer = commandList->getNativeObject(nvrhi::ObjectTypes::VK_CommandBuffer);
            result = NGX_VULKAN_EVALUATE_DLSSD_EXT(vkCommandBuffer, rr->feature, rr->parameters, &params);
        }
#endif
        // NGX changed the API's state behind NVRHI's back.
        commandList->clearState();
        if (NVSDK_NGX_FAILED(result))
        {
            // Not again (Donut_IsDlssRayReconstructionInitialized then returns 0).
            donut::log::warning("Failed to evaluate DLSS-RR, Result = 0x%08x (%ls)", result, GetNGXResultAsString(result));
            rr->evaluateFailed = true;
        }
        commandList->endMarker();
#else
        (void)commandList; (void)dlssRayReconstruction; (void)color; (void)output; (void)depth; (void)motionVectors; (void)diffuseAlbedo;
        (void)specularAlbedo; (void)normalRoughness; (void)specularMotionVectors; (void)worldToView; (void)viewToClip; (void)jitterX; (void)jitterY;
        (void)reset;
#endif
    }

    // Reads back one pixel of a texture (as RGBA32_UINT): Donut_CapturePixel, execute the command
    // list, then Donut_ReadPixelUInts.
    DONUT_API donut::render::PixelReadbackPass* Donut_CreatePixelReadbackPass(App* app, nvrhi::ITexture* texture)
    {
        App* a = app;
        return a->OwnObject(std::make_shared<donut::render::PixelReadbackPass>(a->device(), a->shaderFactory,
            texture, nvrhi::Format::RGBA32_UINT));
    }

    DONUT_API void Donut_CapturePixel(nvrhi::ICommandList* commandList, donut::render::PixelReadbackPass* pixelReadbackPass, int x, int y)
    {
        pixelReadbackPass->Capture(commandList,
            dm::uint2(uint32_t(x), uint32_t(y)));
    }

    // The captured pixel as 4 ints into dst; waits for the GPU if needed.
    DONUT_API void Donut_ReadPixelUInts(donut::render::PixelReadbackPass* pixelReadbackPass, int* dst)
    {
        const dm::uint4 value = pixelReadbackPass->ReadUInts();
        memcpy(dst, &value, sizeof(value));
    }

    // Donut's mip generation (compute) for a color texture with mips.
    DONUT_API donut::render::MipMapGenPass* Donut_CreateMipMapGenPass(App* app, nvrhi::ITexture* texture)
    {
        App* a = app;
        return a->OwnObject(std::make_shared<donut::render::MipMapGenPass>(a->device(), a->shaderFactory,
            texture, donut::render::MipMapGenPass::MODE_COLOR));
    }

    DONUT_API void Donut_DispatchMipMapGen(nvrhi::ICommandList* commandList, donut::render::MipMapGenPass* mipMapGenPass)
    {
        mipMapGenPass->Dispatch(commandList);
    }

    // Inside a render callback: draws the texture's mips over the frame.
    DONUT_API void Donut_DisplayMipMapGen(App* app, FrameContext* frame, donut::render::MipMapGenPass* mipMapGenPass)
    {
        mipMapGenPass->Display(app->sharedCommonPasses(),
            frame->commandList, frame->framebuffer);
    }

    // --- Light probes -------------------------------------------------------------------------

    // numProbes light probes (named "1", "2", ...), disabled until rendered: 256x256 diffuse and
    // 512x512 specular (8 mips) RGBA16_FLOAT cube maps.
    DONUT_API LightProbeSet* Donut_CreateLightProbeSet(App* app, int numProbes)
    {
        App* a = app;
        auto set = std::make_shared<LightProbeSet>();

        nvrhi::TextureDesc cubemapDesc;
        cubemapDesc.arraySize = 6 * uint32_t(numProbes);
        cubemapDesc.dimension = nvrhi::TextureDimension::TextureCubeArray;
        cubemapDesc.isRenderTarget = true;
        cubemapDesc.format = nvrhi::Format::RGBA16_FLOAT;
        cubemapDesc.initialState = nvrhi::ResourceStates::ShaderResource;
        cubemapDesc.keepInitialState = true;

        cubemapDesc.width = 256;
        cubemapDesc.height = 256;
        cubemapDesc.mipLevels = 1;
        set->diffuseTexture = a->device()->createTexture(cubemapDesc);

        cubemapDesc.width = 512;
        cubemapDesc.height = 512;
        cubemapDesc.mipLevels = 8;
        set->specularTexture = a->device()->createTexture(cubemapDesc);

        for (int i = 0; i < numProbes; i++)
        {
            auto probe = std::make_shared<donut::engine::LightProbe>();
            probe->name = std::to_string(i + 1);
            probe->diffuseMap = set->diffuseTexture;
            probe->specularMap = set->specularTexture;
            probe->diffuseArrayIndex = uint32_t(i);
            probe->specularArrayIndex = uint32_t(i);
            probe->bounds = dm::frustum::empty();
            probe->enabled = false;
            set->probes.push_back(probe);
        }

        return a->OwnObject(set);
    }

    DONUT_API int Donut_GetLightProbeCount(LightProbeSet* lightProbeSet)
    {
        return static_cast<int>(lightProbeSet->probes.size());
    }

    DONUT_API const char* Donut_GetLightProbeName(LightProbeSet* lightProbeSet, int index)
    {
        return lightProbeSet->probes[index]->name.c_str();
    }

    DONUT_API int Donut_IsLightProbeEnabled(LightProbeSet* lightProbeSet, int index)
    {
        return lightProbeSet->probes[index]->enabled ? 1 : 0;
    }

    DONUT_API void Donut_SetLightProbeEnabled(LightProbeSet* lightProbeSet, int index, bool enabled)
    {
        lightProbeSet->probes[index]->enabled = enabled != 0;
    }

    DONUT_API void Donut_SetLightProbeScales(LightProbeSet* lightProbeSet, int index, double diffuseScale, double specularScale)
    {
        auto& probe = *lightProbeSet->probes[index];
        probe.diffuseScale = float(diffuseScale);
        probe.specularScale = float(specularScale);
    }

    // Mips of the probes' specular maps, one per roughness level.
    DONUT_API int Donut_GetLightProbeSpecularMipLevels(LightProbeSet* lightProbeSet)
    {
        return static_cast<int>(lightProbeSet->specularTexture->getDesc().mipLevels);
    }

    // Donut's light probe processing: environment map mips, diffuse and specular maps, BRDF table.
    DONUT_API donut::render::LightProbeProcessingPass* Donut_CreateLightProbeProcessingPass(App* app)
    {
        App* a = app;
        return a->OwnObject(std::make_shared<donut::render::LightProbeProcessingPass>(a->device(), a->shaderFactory,
            a->sharedCommonPasses()));
    }

    DONUT_API void Donut_ResetLightProbeProcessingCaches(donut::render::LightProbeProcessingPass* lightProbeProcessingPass)
    {
        lightProbeProcessingPass->ResetCaches();
    }

    // An environment cube map of size x size faces (RGBA16_FLOAT, mipLevels mips) with a depth
    // buffer, and the cube map view that renders it. Place it with Donut_SetLightProbeCaptureTransform.
    DONUT_API LightProbeCapture* Donut_CreateLightProbeCapture(App* app, int size, int mipLevels)
    {
        App* a = app;
        auto capture = std::make_shared<LightProbeCapture>();
        capture->mipLevels = uint32_t(mipLevels);

        nvrhi::TextureDesc cubemapDesc;
        cubemapDesc.arraySize = 6;
        cubemapDesc.width = uint32_t(size);
        cubemapDesc.height = uint32_t(size);
        cubemapDesc.mipLevels = uint32_t(mipLevels);
        cubemapDesc.dimension = nvrhi::TextureDimension::TextureCube;
        cubemapDesc.isRenderTarget = true;
        cubemapDesc.format = nvrhi::Format::RGBA16_FLOAT;
        cubemapDesc.initialState = nvrhi::ResourceStates::RenderTarget;
        cubemapDesc.keepInitialState = true;
        cubemapDesc.clearValue = nvrhi::Color(0.f);
        cubemapDesc.useClearValue = true;
        capture->colorTexture = a->device()->createTexture(cubemapDesc);

        cubemapDesc.mipLevels = 1;
        cubemapDesc.format = ChooseDepthFormat(a->device());
        cubemapDesc.isTypeless = true;
        cubemapDesc.initialState = nvrhi::ResourceStates::DepthWrite;
        capture->depthTexture = a->device()->createTexture(cubemapDesc);

        capture->framebuffer = std::make_shared<donut::engine::FramebufferFactory>(a->device());
        capture->framebuffer->RenderTargets = { capture->colorTexture };
        capture->framebuffer->DepthTarget = capture->depthTexture;

        capture->view.SetArrayViewports(size, 0);
        return a->OwnObject(capture);
    }

    // Centers the cube map view at a world position, rendering from zNear out to cullDistance.
    DONUT_API void Donut_SetLightProbeCaptureTransform(LightProbeCapture* lightProbeCapture, double x, double y, double z, double zNear, double cullDistance)
    {
        auto* capture = lightProbeCapture;
        capture->view.SetTransform(dm::translation(-dm::float3(float(x), float(y), float(z))), float(zNear), float(cullDistance));
        capture->view.UpdateCache();
    }

    // The cube map view (for the view functions) and framebuffer.
    DONUT_API donut::engine::IView* Donut_GetLightProbeCaptureView(LightProbeCapture* lightProbeCapture)
    {
        donut::engine::IView* view = &lightProbeCapture->view;
        return view;
    }

    DONUT_API FramebufferFactoryRef* Donut_GetLightProbeCaptureFramebuffer(LightProbeCapture* lightProbeCapture)
    {
        return &lightProbeCapture->framebuffer;
    }

    // Clears color to black and depth to 0 (reverse Z).
    DONUT_API void Donut_ClearLightProbeCapture(nvrhi::ICommandList* commandList, LightProbeCapture* lightProbeCapture)
    {
        auto* capture = lightProbeCapture;
        nvrhi::ICommandList* cl = commandList;
        cl->clearTextureFloat(capture->colorTexture, nvrhi::AllSubresources, nvrhi::Color(0.f));
        const nvrhi::FormatInfo& depthFormatInfo = nvrhi::getFormatInfo(capture->depthTexture->getDesc().format);
        cl->clearDepthStencilTexture(capture->depthTexture, nvrhi::AllSubresources, true, 0.f, depthFormatInfo.hasStencil, 0);
    }

    // Fits the shadow map's cascades to a directional light and the capture's cube map view.
    DONUT_API void Donut_SetupShadowMapForLightProbeCapture(ShadowMapTarget* shadowMapTarget, donut::engine::Light* light, LightProbeCapture* lightProbeCapture,
        double cullDistance, double zRange, double exponent)
    {
        auto* capture = lightProbeCapture;
        auto* target = shadowMapTarget;
        if (!target->cascaded)
            return;
        target->cascaded->SetupForCubemapView(
            *static_cast<donut::engine::DirectionalLight*>(light),
            capture->view.GetViewOrigin(), float(cullDistance), float(zRange), float(zRange), float(exponent));
    }

    // Fills the capture's environment map mips from mip 0.
    DONUT_API void Donut_GenerateLightProbeCaptureMips(nvrhi::ICommandList* commandList, donut::render::LightProbeProcessingPass* lightProbeProcessingPass, LightProbeCapture* lightProbeCapture)
    {
        auto* capture = lightProbeCapture;
        lightProbeProcessingPass->GenerateCubemapMips(
            commandList, capture->colorTexture, 0, 0, capture->mipLevels - 1);
    }

    // Convolves the capture into a probe's diffuse map.
    DONUT_API void Donut_RenderLightProbeDiffuse(nvrhi::ICommandList* commandList, donut::render::LightProbeProcessingPass* lightProbeProcessingPass, LightProbeCapture* lightProbeCapture,
        LightProbeSet* lightProbeSet, int index)
    {
        auto& probe = *lightProbeSet->probes[index];
        lightProbeProcessingPass->RenderDiffuseMap(
            commandList, lightProbeCapture->colorTexture, nvrhi::AllSubresources,
            probe.diffuseMap, probe.diffuseArrayIndex * 6, 0);
    }

    // Prefilters the capture for a roughness into one mip of a probe's specular map.
    DONUT_API void Donut_RenderLightProbeSpecular(nvrhi::ICommandList* commandList, donut::render::LightProbeProcessingPass* lightProbeProcessingPass, LightProbeCapture* lightProbeCapture,
        LightProbeSet* lightProbeSet, int index, double roughness, int mipLevel)
    {
        auto& probe = *lightProbeSet->probes[index];
        lightProbeProcessingPass->RenderSpecularMap(
            commandList, float(roughness), lightProbeCapture->colorTexture,
            nvrhi::AllSubresources, probe.specularMap, probe.specularArrayIndex * 6, uint32_t(mipLevel));
    }

    // Renders the environment BRDF lookup table the probes share (once is enough).
    DONUT_API void Donut_RenderEnvironmentBrdf(nvrhi::ICommandList* commandList, donut::render::LightProbeProcessingPass* lightProbeProcessingPass)
    {
        lightProbeProcessingPass->RenderEnvironmentBrdfTexture(
            commandList);
    }

    // After its maps are rendered (and the GPU is done): enables a probe, affecting everything
    // within 10 units of the position it was rendered from.
    DONUT_API void Donut_FinishLightProbe(LightProbeSet* lightProbeSet, int index, donut::render::LightProbeProcessingPass* lightProbeProcessingPass, double x, double y, double z)
    {
        auto& probe = *lightProbeSet->probes[index];
        probe.environmentBrdf = lightProbeProcessingPass->GetEnvironmentBrdfTexture();
        const dm::float3 position = dm::float3(float(x), float(y), float(z));
        probe.bounds = dm::frustum::fromBox(dm::box3(position, position).grow(10.f));
        probe.enabled = true;
    }

    // --- Frame commands (valid only inside the render callback) ----------------------------

    // Submits what the frame has recorded so far, and goes on recording into the same command
    // list: work after it (e.g. Donut_ReadPixelUInts) sees the GPU results.
    DONUT_API void Donut_FlushFrameCommandList(App* app, FrameContext* frame)
    {
        FrameContext* ctx = frame;
        ctx->commandList->close();
        app->device()->executeCommandList(ctx->commandList);
        ctx->commandList->open();
    }

    // Async compute in the frame: submits what the frame has recorded so far to the graphics queue,
    // then a closed command list of Donut_CreateComputeQueueCommandList to the compute queue,
    // which waits for the graphics work; the frame goes on recording into the same command list,
    // whose work waits for the compute work. The waits are GPU-side (semaphores / fences).
    DONUT_API void Donut_ExecuteFrameComputeWork(App* app, FrameContext* frame, nvrhi::ICommandList* computeCommandList)
    {
        nvrhi::IDevice* device = app->device();
        FrameContext* ctx = frame;
        ctx->commandList->close();
        const uint64_t graphicsWork = device->executeCommandList(ctx->commandList, nvrhi::CommandQueue::Graphics);
        device->queueWaitForCommandList(nvrhi::CommandQueue::Compute, nvrhi::CommandQueue::Graphics, graphicsWork);
        const uint64_t computeWork = device->executeCommandList(computeCommandList, nvrhi::CommandQueue::Compute);
        device->queueWaitForCommandList(nvrhi::CommandQueue::Graphics, nvrhi::CommandQueue::Compute, computeWork);
        ctx->commandList->open();
    }

    // Saves the frame's color (as recorded so far, which it submits) to an image file: BMP, PNG,
    // JPG or TGA, by the extension. Returns non-zero on success.
    DONUT_API int Donut_SaveFrameToFile(App* app, FrameContext* frame, const char* path)
    {
        App* a = app;
        FrameContext* ctx = frame;
        ctx->commandList->close();
        a->device()->executeCommandList(ctx->commandList);

        // No immediate command list may be open while it runs.
        const bool saved = donut::engine::SaveTextureToFile(a->device(), a->commonPasses(),
            ctx->framebuffer->getDesc().colorAttachments[0].texture, nvrhi::ResourceStates::RenderTarget, path);

        ctx->commandList->open();
        return saved ? 1 : 0;
    }

    DONUT_API void Donut_ClearColor(FrameContext* frame, double r, double g, double b, double a)
    {
        FrameContext* ctx = frame;
        nvrhi::utils::ClearColorAttachment(ctx->commandList, ctx->framebuffer, 0,
            nvrhi::Color(float(r), float(g), float(b), float(a)));
    }

    // Draws vertexCount vertices with no vertex buffers, over the whole framebuffer.
    DONUT_API void Donut_Draw(FrameContext* frame, nvrhi::IGraphicsPipeline* pipeline, int vertexCount)
    {
        FrameContext* ctx = frame;

        nvrhi::GraphicsState state;
        state.pipeline = pipeline;
        state.framebuffer = ctx->framebuffer;
        state.viewport.addViewportAndScissorRect(ctx->framebuffer->getFramebufferInfo().getViewport());
        ctx->commandList->setGraphicsState(state);

        nvrhi::DrawArguments args;
        args.vertexCount = static_cast<uint32_t>(vertexCount);
        ctx->commandList->draw(args);
    }

    // Launches groupsX amplification-shader groups of a meshlet pipeline, over the whole framebuffer.
    DONUT_API void Donut_DispatchMesh(FrameContext* frame, nvrhi::IMeshletPipeline* meshletPipeline, int groupsX)
    {
        FrameContext* ctx = frame;

        nvrhi::MeshletState state;
        state.pipeline = meshletPipeline;
        state.framebuffer = ctx->framebuffer;
        state.viewport.addViewportAndScissorRect(ctx->framebuffer->getFramebufferInfo().getViewport());
        ctx->commandList->setMeshletState(state);

        ctx->commandList->dispatchMesh(static_cast<uint32_t>(groupsX));
    }

    // Traces width x height rays with a shader table, with bindingSet as its global bindings.
    DONUT_API void Donut_DispatchRays(FrameContext* frame, nvrhi::rt::IShaderTable* shaderTable, nvrhi::IBindingSet* bindingSet, int width, int height)
    {
        FrameContext* ctx = frame;

        nvrhi::rt::State state;
        state.shaderTable = shaderTable;
        state.bindings = { bindingSet };
        ctx->commandList->setRayTracingState(state);

        nvrhi::rt::DispatchRaysArguments args;
        args.width = static_cast<uint32_t>(width);
        args.height = static_cast<uint32_t>(height);
        ctx->commandList->dispatchRays(args);
    }

    // Same as Donut_DispatchRays, with a descriptor table (Donut_GetDescriptorTable) bound after
    // the binding set, for pipelines with a bindless layout second.
    DONUT_API void Donut_DispatchRaysWithDescriptorTable(FrameContext* frame, nvrhi::rt::IShaderTable* shaderTable, nvrhi::IBindingSet* bindingSet, nvrhi::IDescriptorTable* descriptorTable,
        int width, int height)
    {
        FrameContext* ctx = frame;

        nvrhi::rt::State state;
        state.shaderTable = shaderTable;
        state.bindings = { bindingSet, descriptorTable };
        ctx->commandList->setRayTracingState(state);

        nvrhi::rt::DispatchRaysArguments args;
        args.width = static_cast<uint32_t>(width);
        args.height = static_cast<uint32_t>(height);
        ctx->commandList->dispatchRays(args);
    }

    // Same as Donut_DispatchRaysWithDescriptorTable, with two binding sets before the descriptor table
    // (pipelines with three binding layouts: two ordinary ones, then a bindless one).
    DONUT_API void Donut_DispatchRaysWithBindingSets(FrameContext* frame, nvrhi::rt::IShaderTable* shaderTable, nvrhi::IBindingSet* bindingSet,
        nvrhi::IBindingSet* secondBindingSet, nvrhi::IDescriptorTable* descriptorTable, int width, int height)
    {
        FrameContext* ctx = frame;

        nvrhi::rt::State state;
        state.shaderTable = shaderTable;
        state.bindings = { bindingSet, secondBindingSet, descriptorTable };
        ctx->commandList->setRayTracingState(state);

        nvrhi::rt::DispatchRaysArguments args;
        args.width = static_cast<uint32_t>(width);
        args.height = static_cast<uint32_t>(height);
        ctx->commandList->dispatchRays(args);
    }

    // Copies a texture over the whole framebuffer, stretched, with Donut's CommonRenderPasses.
    // Call Donut_ClearBindingCache when textures blitted before are released.
    DONUT_API void Donut_BlitTexture(App* app, FrameContext* frame, nvrhi::ITexture* texture)
    {
        App* a = app;
        FrameContext* ctx = frame;
        a->frameCommonPasses(ctx->commandList)->BlitTexture(ctx->commandList, ctx->framebuffer,
            texture, a->bindingCache());
    }

    // Copies one array slice of a texture, stretched, into a rectangle of the framebuffer (pixels).
    DONUT_API void Donut_BlitTextureSlice(App* app, FrameContext* frame, nvrhi::ITexture* texture, int arraySlice,
        double left, double top, double width, double height)
    {
        App* a = app;
        FrameContext* ctx = frame;

        donut::engine::BlitParameters params;
        params.targetFramebuffer = ctx->framebuffer;
        params.targetViewport = nvrhi::Viewport(float(left), float(left + width), float(top), float(top + height), 0.f, 1.f);
        params.sourceTexture = texture;
        params.sourceArraySlice = static_cast<uint32_t>(arraySlice);
        a->frameCommonPasses(ctx->commandList)->BlitTexture(ctx->commandList, params, a->bindingCache());
    }

    // Drops the binding sets Donut_BlitTexture cached, and with them their references to the
    // blitted textures.
    DONUT_API void Donut_ClearBindingCache(App* app)
    {
        app->bindingCache()->Clear();
    }

    // The frame's open command list, for the command list functions (e.g. Donut_WriteBuffer).
    // Don't open, close or execute it: the pass does.
    DONUT_API nvrhi::ICommandList* Donut_GetFrameCommandList(FrameContext* frame)
    {
        return frame->commandList;
    }

    // Starts describing a draw with a graphics pipeline, over the whole framebuffer; add to it
    // with the Donut_Draw* functions, then issue it with Donut_DrawIndexed.
    DONUT_API void Donut_BeginDraw(FrameContext* frame, nvrhi::IGraphicsPipeline* pipeline)
    {
        FrameContext* ctx = frame;
        ctx->draw = nvrhi::GraphicsState();
        ctx->draw.pipeline = pipeline;
        ctx->draw.framebuffer = ctx->framebuffer;
    }

    // Same, into another framebuffer (Donut_CreateFramebuffer; the pipeline must be for its layout).
    DONUT_API void Donut_BeginDrawToFramebuffer(FrameContext* frame, nvrhi::IGraphicsPipeline* pipeline, nvrhi::IFramebuffer* framebuffer)
    {
        FrameContext* ctx = frame;
        ctx->draw = nvrhi::GraphicsState();
        ctx->draw.pipeline = pipeline;
        ctx->draw.framebuffer = framebuffer;
    }

    DONUT_API void Donut_DrawAddBindingSet(FrameContext* frame, nvrhi::IBindingSet* bindingSet)
    {
        frame->draw.bindings.push_back(bindingSet);
    }

    // A descriptor table (Donut_CreateDescriptorTable, Donut_GetDescriptorTable) for the draw, in
    // the pipeline's binding layout order as Donut_DrawAddBindingSet.
    DONUT_API void Donut_DrawAddDescriptorTable(FrameContext* frame, nvrhi::IDescriptorTable* descriptorTable)
    {
        frame->draw.bindings.push_back(descriptorTable);
    }

    // R32_UINT indices.
    DONUT_API void Donut_DrawSetIndexBuffer(FrameContext* frame, nvrhi::IBuffer* indexBuffer)
    {
        frame->draw.indexBuffer = { indexBuffer, nvrhi::Format::R32_UINT, 0 };
    }

    // R16_UINT indices.
    DONUT_API void Donut_DrawSetIndexBuffer16(FrameContext* frame, nvrhi::IBuffer* indexBuffer)
    {
        frame->draw.indexBuffer = { indexBuffer, nvrhi::Format::R16_UINT, 0 };
    }

    // Binds a vertex buffer, starting at byteOffset, to the input layout's slot.
    DONUT_API void Donut_DrawAddVertexBuffer(FrameContext* frame, nvrhi::IBuffer* vertexBuffer, int slot, int byteOffset)
    {
        frame->draw.vertexBuffers.push_back(
            { vertexBuffer, static_cast<uint32_t>(slot), static_cast<uint64_t>(byteOffset) });
    }

    // Draws into this rectangle of the framebuffer (in pixels) instead of all of it.
    DONUT_API void Donut_DrawSetViewport(FrameContext* frame, double left, double top, double width, double height)
    {
        const nvrhi::Viewport viewport(float(left), float(left + width), float(top), float(top + height), 0.f, 1.f);
        frame->draw.viewport = nvrhi::ViewportState().addViewportAndScissorRect(viewport);
    }

    // The draw's scissor rectangle (pixels left to right, top to bottom), after Donut_DrawSetViewport
    // or for the framebuffer's viewport when none was set.
    DONUT_API void Donut_DrawSetScissor(FrameContext* frame, int left, int top, int right, int bottom)
    {
        if (frame->draw.viewport.viewports.empty())
            frame->draw.viewport.addViewportAndScissorRect(frame->draw.framebuffer->getFramebufferInfo().getViewport());
        frame->draw.viewport.scissorRects[0] = nvrhi::Rect(left, right, top, bottom);
    }

    // One more viewport (with its scissor rectangle) for the draw, after those set or added before:
    // geometry shaders pick one per primitive (SV_ViewportArrayIndex).
    DONUT_API void Donut_DrawAddViewport(FrameContext* frame, double left, double top, double width, double height)
    {
        const nvrhi::Viewport viewport(float(left), float(left + width), float(top), float(top + height), 0.f, 1.f);
        frame->draw.viewport.addViewportAndScissorRect(viewport);
    }

    DONUT_API void Donut_DrawIndexed(FrameContext* frame, int indexCount)
    {
        FrameContext* ctx = frame;
        if (ctx->draw.viewport.viewports.empty())
            ctx->draw.viewport.addViewportAndScissorRect(ctx->draw.framebuffer->getFramebufferInfo().getViewport());
        ctx->commandList->setGraphicsState(ctx->draw);

        nvrhi::DrawArguments args;
        args.vertexCount = static_cast<uint32_t>(indexCount);
        ctx->commandList->drawIndexed(args);
    }

    // Same, instanceCount times (instance attributes advance per instance).
    DONUT_API void Donut_DrawIndexedInstanced(FrameContext* frame, int indexCount, int instanceCount)
    {
        FrameContext* ctx = frame;
        if (ctx->draw.viewport.viewports.empty())
            ctx->draw.viewport.addViewportAndScissorRect(ctx->draw.framebuffer->getFramebufferInfo().getViewport());
        ctx->commandList->setGraphicsState(ctx->draw);

        nvrhi::DrawArguments args;
        args.vertexCount = static_cast<uint32_t>(indexCount);
        args.instanceCount = static_cast<uint32_t>(instanceCount);
        ctx->commandList->drawIndexed(args);
    }

    // Same, with byteSize bytes of push constants from data (the binding set's
    // Donut_BindPushConstants item). The draw described stays, so this can repeat with other
    // push constants.
    DONUT_API void Donut_DrawIndexedWithPushConstants(FrameContext* frame, int indexCount, const void* data, int byteSize)
    {
        FrameContext* ctx = frame;
        if (ctx->draw.viewport.viewports.empty())
            ctx->draw.viewport.addViewportAndScissorRect(ctx->draw.framebuffer->getFramebufferInfo().getViewport());
        // NVRHI skips the parts of the state that haven't changed since the previous draw.
        ctx->commandList->setGraphicsState(ctx->draw);
        ctx->commandList->setPushConstants(data, static_cast<size_t>(byteSize));

        nvrhi::DrawArguments args;
        args.vertexCount = static_cast<uint32_t>(indexCount);
        ctx->commandList->drawIndexed(args);
    }

    // Same, instanceCount times.
    DONUT_API void Donut_DrawIndexedInstancedWithPushConstants(FrameContext* frame, int indexCount, int instanceCount, const void* data, int byteSize)
    {
        FrameContext* ctx = frame;
        if (ctx->draw.viewport.viewports.empty())
            ctx->draw.viewport.addViewportAndScissorRect(ctx->draw.framebuffer->getFramebufferInfo().getViewport());
        ctx->commandList->setGraphicsState(ctx->draw);
        ctx->commandList->setPushConstants(data, static_cast<size_t>(byteSize));

        nvrhi::DrawArguments args;
        args.vertexCount = static_cast<uint32_t>(indexCount);
        args.instanceCount = static_cast<uint32_t>(instanceCount);
        ctx->commandList->drawIndexed(args);
    }

    // Same, drawing indexCount indices from startIndex of the index buffer, added to baseVertex.
    // indexCount indices from startIndex, offset by baseVertex, in the current draw state.
    DONUT_API void Donut_DrawIndexedRange(FrameContext* frame, int indexCount, int startIndex, int baseVertex)
    {
        FrameContext* ctx = frame;
        if (ctx->draw.viewport.viewports.empty())
            ctx->draw.viewport.addViewportAndScissorRect(ctx->draw.framebuffer->getFramebufferInfo().getViewport());
        ctx->commandList->setGraphicsState(ctx->draw);

        nvrhi::DrawArguments args;
        args.vertexCount = static_cast<uint32_t>(indexCount);
        args.startIndexLocation = static_cast<uint32_t>(startIndex);
        args.startVertexLocation = static_cast<uint32_t>(baseVertex);
        ctx->commandList->drawIndexed(args);
    }

    DONUT_API void Donut_DrawIndexedRangeWithPushConstants(FrameContext* frame, int indexCount, int startIndex, int baseVertex,
        const void* data, int byteSize)
    {
        FrameContext* ctx = frame;
        if (ctx->draw.viewport.viewports.empty())
            ctx->draw.viewport.addViewportAndScissorRect(ctx->draw.framebuffer->getFramebufferInfo().getViewport());
        ctx->commandList->setGraphicsState(ctx->draw);
        ctx->commandList->setPushConstants(data, static_cast<size_t>(byteSize));

        nvrhi::DrawArguments args;
        args.vertexCount = static_cast<uint32_t>(indexCount);
        args.startIndexLocation = static_cast<uint32_t>(startIndex);
        args.startVertexLocation = static_cast<uint32_t>(baseVertex);
        ctx->commandList->drawIndexed(args);
    }

    // Values that decide whether draws happen: D3D12 predication, Vulkan conditional rendering.
    // NVRHI has neither: a native buffer the CPU writes (upload heap / host-visible, mapped all
    // along), which the GPU reads when it executes the draws. 8 bytes per value: D3D12 reads 64
    // bits, Vulkan the low 32.
    struct PredicationBuffer
    {
        nvrhi::GraphicsAPI api = nvrhi::GraphicsAPI::D3D12;
        uint64_t* values = nullptr;
        uint32_t count = 0;
#if DONUT_WITH_DX12
        Microsoft::WRL::ComPtr<ID3D12Resource> resource;
#endif
#if DONUT_WITH_VULKAN
        VkDevice device = VK_NULL_HANDLE;
        VkBuffer buffer = VK_NULL_HANDLE;
        VkDeviceMemory memory = VK_NULL_HANDLE;
#endif

        ~PredicationBuffer()
        {
#if DONUT_WITH_VULKAN
            if (buffer != VK_NULL_HANDLE)
                VULKAN_HPP_DEFAULT_DISPATCHER.vkDestroyBuffer(device, buffer, nullptr);
            if (memory != VK_NULL_HANDLE)
                VULKAN_HPP_DEFAULT_DISPATCHER.vkFreeMemory(device, memory, nullptr);
#endif
        }
    };

    // Non-zero if pixel shaders can use rasterizer ordered views (HLSL's RasterizerOrderedTexture2D
    // and the like): accesses to them from overlapping pixels happen in the order of the
    // primitives drawn. D3D11 and D3D12 with ROVsSupported, Vulkan with fragment shader pixel
    // interlock (VK_EXT_fragment_shader_interlock; DXC compiles them to that).
    DONUT_API int Donut_HasRasterizerOrderedViews(App* app)
    {
        return app->rasterizerOrderedViews ? 1 : 0;
    }

    // Non-zero if pixel shaders can read the barycentric coordinates of their pixel in its triangle
    // (SV_Barycentrics) and the attributes of the triangle's vertices (GetAttributeAtVertex on
    // nointerpolation inputs): D3D12 with BarycentricsSupported (shader model 6.1), Vulkan with
    // VK_KHR_fragment_shader_barycentric; not D3D11.
    DONUT_API int Donut_HasBarycentrics(App* app)
    {
        return app->barycentrics ? 1 : 0;
    }

    // A ShaderExecutionReordering value: whether ray generation shaders can trace rays into hit
    // objects, reorder their threads by them (MaybeReorderThread) and then invoke their hit or miss
    // shaders. D3D12: shader model 6.9 with raytracing tier 1.2 (HitObjects: D3D12 doesn't say
    // whether the GPU reorders). Vulkan: VK_NV_ray_tracing_invocation_reorder (ray tracing apps
    // only; Reorders if the GPU reorders, from rayTracingInvocationReorderReorderingHint). None on
    // D3D11.
    DONUT_API int Donut_GetShaderExecutionReordering(App* app)
    {
        return app->shaderExecutionReordering;
    }

    // ComputeDerivatives bits: D3D12 with shader model 6.6 has both; Vulkan with
    // VK_KHR_compute_shader_derivatives what the GPU has; 0 on D3D11.
    DONUT_API int Donut_GetComputeShaderDerivatives(App* app)
    {
        return app->computeShaderDerivatives;
    }

    // Non-zero if blend states can do logic operations (Donut_GraphicsPipelineSetLogicOp): D3D11 and
    // D3D12 with OutputMergerLogicOp, Vulkan with the logicOp feature.
    DONUT_API int Donut_HasLogicOps(App* app)
    {
        return app->logicOps ? 1 : 0;
    }

    DONUT_API int Donut_HasDepthBoundsTest(App* app)
    {
        return app->depthBoundsTest ? 1 : 0;
    }

    // The device's memory heaps now (their count): this process's usage of each and its budget, the
    // memory it can use before the system has to page or fail allocations. Vulkan's memory heaps,
    // with VK_EXT_memory_budget (without it the usage is 0 and the budget the heap's size); D3D's
    // local (video) and non-local (system) memory segment groups, from DXGI. Read back by
    // Donut_GetMemoryHeapUsage, Donut_GetMemoryHeapBudget and Donut_GetMemoryHeapFlags.
    DONUT_API int Donut_QueryMemoryBudget(App* app)
    {
        App* a = app;
        a->memoryHeaps.clear();
        nvrhi::IDevice* device = a->device();
#if DONUT_WITH_VULKAN
        if (device->getGraphicsAPI() == nvrhi::GraphicsAPI::VULKAN)
        {
            const vk::PhysicalDevice physicalDevice = DeviceManagerVKAccess::PhysicalDevice(
                static_cast<DeviceManager_VK*>(a->deviceManager.get()));
            const bool budgetExtension = a->deviceManager->IsVulkanDeviceExtensionEnabled(VK_EXT_MEMORY_BUDGET_EXTENSION_NAME);
            VkPhysicalDeviceMemoryBudgetPropertiesEXT budget{ VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_MEMORY_BUDGET_PROPERTIES_EXT };
            VkPhysicalDeviceMemoryProperties2 properties{ VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_MEMORY_PROPERTIES_2 };
            if (budgetExtension)
                properties.pNext = &budget;
            VULKAN_HPP_DEFAULT_DISPATCHER.vkGetPhysicalDeviceMemoryProperties2(physicalDevice, &properties);
            for (uint32_t i = 0; i < properties.memoryProperties.memoryHeapCount; i++)
            {
                const VkMemoryHeap& heap = properties.memoryProperties.memoryHeaps[i];
                MemoryHeap h;
                h.usage = budgetExtension ? double(budget.heapUsage[i]) : 0.0;
                h.budget = budgetExtension ? double(budget.heapBudget[i]) : double(heap.size);
                h.flags = ((heap.flags & VK_MEMORY_HEAP_DEVICE_LOCAL_BIT) ? MemoryHeapFlag_DeviceLocal : 0)
                    | ((heap.flags & VK_MEMORY_HEAP_MULTI_INSTANCE_BIT) ? MemoryHeapFlag_MultiInstance : 0);
                a->memoryHeaps.push_back(h);
            }
            return int(a->memoryHeaps.size());
        }
#endif
#if DONUT_WITH_DX11 || DONUT_WITH_DX12
        Microsoft::WRL::ComPtr<IDXGIAdapter3> adapter;
#if DONUT_WITH_DX12
        if (device->getGraphicsAPI() == nvrhi::GraphicsAPI::D3D12)
        {
            ID3D12Device* d3dDevice = device->getNativeObject(nvrhi::ObjectTypes::D3D12_Device);
            Microsoft::WRL::ComPtr<IDXGIFactory4> factory;
            if (SUCCEEDED(CreateDXGIFactory2(0, IID_PPV_ARGS(&factory))))
                factory->EnumAdapterByLuid(d3dDevice->GetAdapterLuid(), IID_PPV_ARGS(&adapter));
        }
#endif
#if DONUT_WITH_DX11
        if (device->getGraphicsAPI() == nvrhi::GraphicsAPI::D3D11)
        {
            ID3D11Device* d3dDevice = device->getNativeObject(nvrhi::ObjectTypes::D3D11_Device);
            Microsoft::WRL::ComPtr<IDXGIDevice> dxgiDevice;
            Microsoft::WRL::ComPtr<IDXGIAdapter> dxgiAdapter;
            if (SUCCEEDED(d3dDevice->QueryInterface(IID_PPV_ARGS(&dxgiDevice))) && SUCCEEDED(dxgiDevice->GetAdapter(&dxgiAdapter)))
                dxgiAdapter.As(&adapter);
        }
#endif
        if (adapter)
        {
            const DXGI_MEMORY_SEGMENT_GROUP groups[] = { DXGI_MEMORY_SEGMENT_GROUP_LOCAL, DXGI_MEMORY_SEGMENT_GROUP_NON_LOCAL };
            for (DXGI_MEMORY_SEGMENT_GROUP group : groups)
            {
                DXGI_QUERY_VIDEO_MEMORY_INFO info = {};
                if (FAILED(adapter->QueryVideoMemoryInfo(0, group, &info)))
                    continue;
                MemoryHeap h;
                h.usage = double(info.CurrentUsage);
                h.budget = double(info.Budget);
                h.flags = group == DXGI_MEMORY_SEGMENT_GROUP_LOCAL ? MemoryHeapFlag_DeviceLocal : 0;
                a->memoryHeaps.push_back(h);
            }
        }
#endif
        return int(a->memoryHeaps.size());
    }

    // A memory heap's usage and budget in bytes, and its MemoryHeapFlag bits, as
    // Donut_QueryMemoryBudget last found them.
    DONUT_API double Donut_GetMemoryHeapUsage(App* app, int heap)
    {
        const App* a = app;
        return heap >= 0 && size_t(heap) < a->memoryHeaps.size() ? a->memoryHeaps[heap].usage : 0.0;
    }

    DONUT_API double Donut_GetMemoryHeapBudget(App* app, int heap)
    {
        const App* a = app;
        return heap >= 0 && size_t(heap) < a->memoryHeaps.size() ? a->memoryHeaps[heap].budget : 0.0;
    }

    DONUT_API int Donut_GetMemoryHeapFlags(App* app, int heap)
    {
        const App* a = app;
        return heap >= 0 && size_t(heap) < a->memoryHeaps.size() ? a->memoryHeaps[heap].flags : 0;
    }

    // Calibrated timestamps (Donut_CreateCalibratedTimestamps): timestamps of several time domains
    // (clocks) sampled together, the device's (the GPU's timestamp counter) among them. Vulkan's
    // VK_EXT_calibrated_timestamps (VkTimeDomainEXT values: 0 device, 1 CLOCK_MONOTONIC, 2
    // CLOCK_MONOTONIC_RAW, 3 QueryPerformanceCounter); D3D12's command queue clock calibration
    // (the device's and QueryPerformanceCounter's). Null if the device can't (D3D11, or Vulkan
    // without the extension). Release it with Donut_ReleaseObject.
    DONUT_API CalibratedTimestamps* Donut_CreateCalibratedTimestamps(App* app)
    {
        App* a = app;
        nvrhi::IDevice* device = a->device();
        auto timestamps = std::make_shared<CalibratedTimestamps>();
        timestamps->app = a;
        timestamps->api = device->getGraphicsAPI();
#if DONUT_WITH_VULKAN
        if (timestamps->api == nvrhi::GraphicsAPI::VULKAN)
        {
            if (!a->deviceManager->IsVulkanDeviceExtensionEnabled(VK_EXT_CALIBRATED_TIMESTAMPS_EXTENSION_NAME)
                || !VULKAN_HPP_DEFAULT_DISPATCHER.vkGetPhysicalDeviceCalibrateableTimeDomainsEXT
                || !VULKAN_HPP_DEFAULT_DISPATCHER.vkGetCalibratedTimestampsEXT)
                return nullptr;
            const vk::PhysicalDevice physicalDevice = DeviceManagerVKAccess::PhysicalDevice(
                static_cast<DeviceManager_VK*>(a->deviceManager.get()));
            uint32_t count = 0;
            if (VULKAN_HPP_DEFAULT_DISPATCHER.vkGetPhysicalDeviceCalibrateableTimeDomainsEXT(physicalDevice, &count, nullptr) != VK_SUCCESS)
                return nullptr;
            std::vector<VkTimeDomainEXT> domains(count);
            if (VULKAN_HPP_DEFAULT_DISPATCHER.vkGetPhysicalDeviceCalibrateableTimeDomainsEXT(physicalDevice, &count, domains.data()) != VK_SUCCESS)
                return nullptr;
            // The domains a calibration can sample: the device's and the hosts' clocks.
            for (VkTimeDomainEXT domain : domains)
            {
                if (domain == VK_TIME_DOMAIN_DEVICE_EXT || domain == VK_TIME_DOMAIN_CLOCK_MONOTONIC_EXT
                    || domain == VK_TIME_DOMAIN_CLOCK_MONOTONIC_RAW_EXT || domain == VK_TIME_DOMAIN_QUERY_PERFORMANCE_COUNTER_EXT)
                    timestamps->domains.push_back(int(domain));
            }
        }
#endif
#if DONUT_WITH_DX12
        if (timestamps->api == nvrhi::GraphicsAPI::D3D12)
        {
            timestamps->domains.push_back(0);   // The device's.
            timestamps->domains.push_back(3);   // QueryPerformanceCounter.
        }
#endif
        if (timestamps->domains.empty())
            return nullptr;
        timestamps->timestamps.resize(timestamps->domains.size());
        return a->OwnObject(timestamps);
    }

    // Its time domains: their number, and each one's VkTimeDomainEXT value.
    DONUT_API int Donut_GetCalibratedTimeDomainCount(CalibratedTimestamps* calibratedTimestamps)
    {
        return int(calibratedTimestamps->domains.size());
    }

    DONUT_API int Donut_GetCalibratedTimeDomain(CalibratedTimestamps* calibratedTimestamps, int index)
    {
        if (index < 0 || size_t(index) >= calibratedTimestamps->domains.size())
            return -1;
        return calibratedTimestamps->domains[size_t(index)];
    }

    // Samples the timestamps of all its domains at once (vkGetCalibratedTimestampsEXT,
    // ID3D12CommandQueue::GetClockCalibration). Returns 0 on failure.
    DONUT_API int Donut_SampleCalibratedTimestamps(CalibratedTimestamps* calibratedTimestamps)
    {
        CalibratedTimestamps* t = calibratedTimestamps;
        nvrhi::IDevice* device = t->app->device();
#if DONUT_WITH_VULKAN
        if (t->api == nvrhi::GraphicsAPI::VULKAN)
        {
            std::vector<VkCalibratedTimestampInfoEXT> infos(t->domains.size());
            for (size_t i = 0; i < infos.size(); i++)
            {
                infos[i].sType = VK_STRUCTURE_TYPE_CALIBRATED_TIMESTAMP_INFO_EXT;
                infos[i].timeDomain = VkTimeDomainEXT(t->domains[i]);
            }
            VkDevice vkDevice = device->getNativeObject(nvrhi::ObjectTypes::VK_Device);
            uint64_t maxDeviation = 0;
            if (VULKAN_HPP_DEFAULT_DISPATCHER.vkGetCalibratedTimestampsEXT(vkDevice, uint32_t(infos.size()), infos.data(),
                t->timestamps.data(), &maxDeviation) != VK_SUCCESS)
                return 0;
            t->maxDeviation = maxDeviation;
            return 1;
        }
#endif
#if DONUT_WITH_DX12
        if (t->api == nvrhi::GraphicsAPI::D3D12)
        {
            ID3D12CommandQueue* queue = device->getNativeQueue(nvrhi::ObjectTypes::D3D12_CommandQueue, nvrhi::CommandQueue::Graphics);
            UINT64 gpuTimestamp = 0;
            UINT64 cpuTimestamp = 0;
            if (!queue || FAILED(queue->GetClockCalibration(&gpuTimestamp, &cpuTimestamp)))
                return 0;
            t->timestamps[0] = gpuTimestamp;
            t->timestamps[1] = cpuTimestamp;
            t->maxDeviation = 0;
            return 1;
        }
#endif
        return 0;
    }

    // The last sample's timestamp of domain index, in its domain's ticks (the device's: of
    // Donut_GetTimestampPeriod nanoseconds); the sample's maximum deviation between the domains in
    // nanoseconds (Vulkan's; 0 on D3D12, which reports none).
    DONUT_API double Donut_GetCalibratedTimestamp(CalibratedTimestamps* calibratedTimestamps, int index)
    {
        if (index < 0 || size_t(index) >= calibratedTimestamps->timestamps.size())
            return 0.0;
        return double(calibratedTimestamps->timestamps[size_t(index)]);
    }

    DONUT_API double Donut_GetCalibratedTimestampsMaxDeviation(CalibratedTimestamps* calibratedTimestamps)
    {
        return double(calibratedTimestamps->maxDeviation);
    }

    // The nanoseconds of one tick of the device's timestamps: Vulkan's timestampPeriod limit;
    // 1e9 / the graphics queue's timestamp frequency on D3D12; 0 if unknown.
    DONUT_API double Donut_GetTimestampPeriod(App* app)
    {
        App* a = app;
        nvrhi::IDevice* device = a->device();
#if DONUT_WITH_VULKAN
        if (device->getGraphicsAPI() == nvrhi::GraphicsAPI::VULKAN)
        {
            const vk::PhysicalDevice physicalDevice = DeviceManagerVKAccess::PhysicalDevice(
                static_cast<DeviceManager_VK*>(a->deviceManager.get()));
            return double(physicalDevice.getProperties().limits.timestampPeriod);
        }
#endif
#if DONUT_WITH_DX12
        if (device->getGraphicsAPI() == nvrhi::GraphicsAPI::D3D12)
        {
            ID3D12CommandQueue* queue = device->getNativeQueue(nvrhi::ObjectTypes::D3D12_CommandQueue, nvrhi::CommandQueue::Graphics);
            UINT64 frequency = 0;
            if (queue && SUCCEEDED(queue->GetTimestampFrequency(&frequency)) && frequency > 0)
                return 1e9 / double(frequency);
        }
#endif
        return 0.0;
    }

    // LineRasterization bits: the line rasterization modes pipelines can have
    // (Donut_GraphicsPipelineSetLineRasterization): Vulkan's with VK_EXT_line_rasterization's
    // features, plain and stippled; D3D's rectangular (quadrilateral), Bresenham (aliased) and smooth
    // (alpha antialiased) lines, unstippled.
    DONUT_API int Donut_GetLineRasterizationModes(App* app)
    {
        return app->lineRasterizationModes;
    }

    // The widest lines can be: Vulkan's lineWidthRange with the wideLines feature, else 1.
    DONUT_API double Donut_GetMaxLineWidth(App* app)
    {
        return app->maxLineWidth;
    }

    // Non-zero if pixel shaders can run in full quads, helper invocations taking part in quad
    // operations (QuadReadLaneAt...): Vulkan with VK_KHR_shader_quad_control (SPIR-V's
    // RequireFullQuadsKHR and QuadDerivativesKHR execution modes), D3D12 always.
    DONUT_API int Donut_HasShaderQuadControl(App* app)
    {
        return app->shaderQuadControl ? 1 : 0;
    }

    // AdvancedBlend bits: the advanced blend operations blend states can do
    // (Donut_GraphicsPipelineSetAdvancedBlendOp): Vulkan with VK_EXT_blend_operation_advanced and
    // its coherent operations; 0 elsewhere.
    DONUT_API int Donut_GetAdvancedBlendOperations(App* app)
    {
        return app->advancedBlendOperations;
    }

    // Non-zero if shaders can compute with native 16-bit types (float16_t, int16_t, uint16_t; the
    // shaders are compiled with -enable-16bit-types, as ShaderMake does from shader model 6.2) and
    // read them from structured buffers: D3D12 with Native16BitShaderOpsSupported, Vulkan with
    // shaderFloat16, shaderInt16 and storageBuffer16BitAccess; not D3D11.
    DONUT_API int Donut_HasNative16BitShaderOps(App* app)
    {
        return app->native16Bit ? 1 : 0;
    }

    // Non-zero if, besides, push constants and constant buffers can hold 16-bit values: D3D12 with
    // native 16-bit shader ops, Vulkan with storagePushConstant16 and
    // uniformAndStorageBuffer16BitAccess too.
    DONUT_API int Donut_HasNative16BitConstants(App* app)
    {
        return app->native16BitConstants ? 1 : 0;
    }

    // Non-zero if descriptors can be pushed into command buffers (Vulkan's VK_KHR_push_descriptor):
    // Donut_CreatePushDescriptorPipeline. Not D3D, which has root descriptors instead.
    DONUT_API int Donut_HasPushDescriptors(App* app)
    {
#if DONUT_WITH_VULKAN
        return app->device()->getGraphicsAPI() == nvrhi::GraphicsAPI::VULKAN
            && app->deviceManager->IsVulkanDeviceExtensionEnabled("VK_KHR_push_descriptor")
            && VULKAN_HPP_DEFAULT_DISPATCHER.vkCmdPushDescriptorSetKHR ? 1 : 0;
#else
        return 0;
#endif
    }

    // The most descriptors a push can set (VkPhysicalDevicePushDescriptorPropertiesKHR's
    // maxPushDescriptors); 0 without push descriptors.
    DONUT_API int Donut_GetMaxPushDescriptors(App* app)
    {
        if (!Donut_HasPushDescriptors(app))
            return 0;
#if DONUT_WITH_VULKAN
        VkPhysicalDevicePushDescriptorPropertiesKHR pushDescriptor{
            VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_PUSH_DESCRIPTOR_PROPERTIES_KHR };
        VkPhysicalDeviceProperties2 properties2{ VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_PROPERTIES_2 };
        properties2.pNext = &pushDescriptor;
        VULKAN_HPP_DEFAULT_DISPATCHER.vkGetPhysicalDeviceProperties2(
            DeviceManagerVKAccess::PhysicalDevice(static_cast<DeviceManager_VK*>(app->deviceManager.get())), &properties2);
        return int(pushDescriptor.maxPushDescriptors);
#else
        return 0;
#endif
    }

#if DONUT_WITH_VULKAN
    static VkDescriptorType ConvertRawDescriptorType(int type)
    {
        return type == RawDescriptor_ConstantBuffer ? VK_DESCRIPTOR_TYPE_UNIFORM_BUFFER
            : type == RawDescriptor_TextureSampler ? VK_DESCRIPTOR_TYPE_COMBINED_IMAGE_SAMPLER
            : type == RawDescriptor_Texture ? VK_DESCRIPTOR_TYPE_SAMPLED_IMAGE : VK_DESCRIPTOR_TYPE_SAMPLER;
    }

    static VkDescriptorSetLayoutBinding ConvertRawBinding(const RawBinding& b)
    {
        VkDescriptorSetLayoutBinding binding{};
        binding.binding = uint32_t(b.binding);
        binding.descriptorType = ConvertRawDescriptorType(b.type);
        binding.descriptorCount = 1;
        const auto shaderType = static_cast<nvrhi::ShaderType>(b.shaderType);
        if ((shaderType & nvrhi::ShaderType::Vertex) != 0)
            binding.stageFlags |= VK_SHADER_STAGE_VERTEX_BIT;
        if ((shaderType & nvrhi::ShaderType::Geometry) != 0)
            binding.stageFlags |= VK_SHADER_STAGE_GEOMETRY_BIT;
        if ((shaderType & nvrhi::ShaderType::Pixel) != 0)
            binding.stageFlags |= VK_SHADER_STAGE_FRAGMENT_BIT;
        return binding;
    }

    // A raw pipeline's set layouts (with flags), its pipeline layout and its pipeline (with
    // pipelineFlags), into objects. Returns false (after logging why) on failure.
    static bool CreateRawGraphicsPipeline(RawPipelineObjects& objects, const RawGraphicsPipelineDesc& d,
        const std::vector<std::vector<RawBinding>>& sets, VkDescriptorSetLayoutCreateFlags setLayoutFlags,
        VkPipelineCreateFlags pipelineFlags)
    {
        VkDevice device = objects.app->device()->getNativeObject(nvrhi::ObjectTypes::VK_Device);
        for (const auto& set : sets)
        {
            std::vector<VkDescriptorSetLayoutBinding> bindings;
            for (const auto& b : set)
                bindings.push_back(ConvertRawBinding(b));
            VkDescriptorSetLayoutCreateInfo setLayoutInfo{ VK_STRUCTURE_TYPE_DESCRIPTOR_SET_LAYOUT_CREATE_INFO };
            setLayoutInfo.flags = setLayoutFlags;
            setLayoutInfo.bindingCount = uint32_t(bindings.size());
            setLayoutInfo.pBindings = bindings.data();
            VkDescriptorSetLayout setLayout = VK_NULL_HANDLE;
            if (VULKAN_HPP_DEFAULT_DISPATCHER.vkCreateDescriptorSetLayout(device, &setLayoutInfo, nullptr, &setLayout) != VK_SUCCESS)
            {
                donut::log::error("Cannot create a descriptor set layout");
                return false;
            }
            objects.setLayouts.push_back(setLayout);
        }
        VkPipelineLayoutCreateInfo layoutInfo{ VK_STRUCTURE_TYPE_PIPELINE_LAYOUT_CREATE_INFO };
        layoutInfo.setLayoutCount = uint32_t(objects.setLayouts.size());
        layoutInfo.pSetLayouts = objects.setLayouts.data();
        if (VULKAN_HPP_DEFAULT_DISPATCHER.vkCreatePipelineLayout(device, &layoutInfo, nullptr, &objects.pipelineLayout) != VK_SUCCESS)
        {
            donut::log::error("Cannot create a pipeline layout");
            return false;
        }

        // The shaders: NVRHI's modules, their entry points.
        VkPipelineShaderStageCreateInfo stages[2] = {};
        nvrhi::IShader* shaders[2] = { d.vertexShader, d.pixelShader };
        const VkShaderStageFlagBits stageBits[2] = { VK_SHADER_STAGE_VERTEX_BIT, VK_SHADER_STAGE_FRAGMENT_BIT };
        for (int i = 0; i < 2; i++)
        {
            stages[i].sType = VK_STRUCTURE_TYPE_PIPELINE_SHADER_STAGE_CREATE_INFO;
            stages[i].stage = stageBits[i];
            stages[i].module = vkHandleFrom<VkShaderModule>(shaders[i]->getNativeObject(nvrhi::ObjectTypes::VK_ShaderModule));
            stages[i].pName = shaders[i]->getDesc().entryName.c_str();
        }

        // The vertex input: attribute i at location i, from its vertex buffer slot.
        std::vector<VkVertexInputAttributeDescription> attributes;
        std::vector<VkVertexInputBindingDescription> vertexBindings;
        const uint32_t attributeCount = d.inputLayout ? d.inputLayout->getNumAttributes() : 0;
        for (uint32_t i = 0; i < attributeCount; i++)
        {
            const nvrhi::VertexAttributeDesc* attribute = d.inputLayout->getAttributeDesc(i);
            attributes.push_back({ i, attribute->bufferIndex, nvrhi::vulkan::convertFormat(attribute->format), attribute->offset });
            bool found = false;
            for (const auto& vb : vertexBindings)
                found = found || vb.binding == attribute->bufferIndex;
            if (!found)
                vertexBindings.push_back({ attribute->bufferIndex, attribute->elementStride,
                    attribute->isInstanced ? VK_VERTEX_INPUT_RATE_INSTANCE : VK_VERTEX_INPUT_RATE_VERTEX });
        }
        VkPipelineVertexInputStateCreateInfo vertexInput{ VK_STRUCTURE_TYPE_PIPELINE_VERTEX_INPUT_STATE_CREATE_INFO };
        vertexInput.vertexBindingDescriptionCount = uint32_t(vertexBindings.size());
        vertexInput.pVertexBindingDescriptions = vertexBindings.data();
        vertexInput.vertexAttributeDescriptionCount = uint32_t(attributes.size());
        vertexInput.pVertexAttributeDescriptions = attributes.data();

        VkPipelineInputAssemblyStateCreateInfo inputAssembly{ VK_STRUCTURE_TYPE_PIPELINE_INPUT_ASSEMBLY_STATE_CREATE_INFO };
        inputAssembly.topology = VK_PRIMITIVE_TOPOLOGY_TRIANGLE_LIST;
        VkPipelineViewportStateCreateInfo viewport{ VK_STRUCTURE_TYPE_PIPELINE_VIEWPORT_STATE_CREATE_INFO };
        viewport.viewportCount = 1;
        viewport.scissorCount = 1;
        VkPipelineRasterizationStateCreateInfo rasterization{ VK_STRUCTURE_TYPE_PIPELINE_RASTERIZATION_STATE_CREATE_INFO };
        rasterization.polygonMode = VK_POLYGON_MODE_FILL;
        rasterization.cullMode = d.cullMode == nvrhi::RasterCullMode::Back ? VK_CULL_MODE_BACK_BIT
            : d.cullMode == nvrhi::RasterCullMode::Front ? VK_CULL_MODE_FRONT_BIT : VK_CULL_MODE_NONE;
        rasterization.frontFace = d.frontCounterClockwise ? VK_FRONT_FACE_COUNTER_CLOCKWISE : VK_FRONT_FACE_CLOCKWISE;
        rasterization.lineWidth = 1.f;
        VkPipelineMultisampleStateCreateInfo multisample{ VK_STRUCTURE_TYPE_PIPELINE_MULTISAMPLE_STATE_CREATE_INFO };
        multisample.rasterizationSamples = VkSampleCountFlagBits(d.framebufferInfo.sampleCount);
        VkPipelineDepthStencilStateCreateInfo depthStencil{ VK_STRUCTURE_TYPE_PIPELINE_DEPTH_STENCIL_STATE_CREATE_INFO };
        depthStencil.depthTestEnable = d.depthTest ? VK_TRUE : VK_FALSE;
        depthStencil.depthWriteEnable = d.depthWrite ? VK_TRUE : VK_FALSE;
        // nvrhi::ComparisonFunc is VkCompareOp + 1.
        depthStencil.depthCompareOp = VkCompareOp(int(d.depthFunc) - 1);
        std::vector<VkPipelineColorBlendAttachmentState> blendAttachments(d.framebufferInfo.colorFormats.size());
        for (auto& attachment : blendAttachments)
            attachment.colorWriteMask = VK_COLOR_COMPONENT_R_BIT | VK_COLOR_COMPONENT_G_BIT | VK_COLOR_COMPONENT_B_BIT | VK_COLOR_COMPONENT_A_BIT;
        VkPipelineColorBlendStateCreateInfo colorBlend{ VK_STRUCTURE_TYPE_PIPELINE_COLOR_BLEND_STATE_CREATE_INFO };
        colorBlend.attachmentCount = uint32_t(blendAttachments.size());
        colorBlend.pAttachments = blendAttachments.data();
        const VkDynamicState dynamicStates[] = { VK_DYNAMIC_STATE_VIEWPORT, VK_DYNAMIC_STATE_SCISSOR };
        VkPipelineDynamicStateCreateInfo dynamic{ VK_STRUCTURE_TYPE_PIPELINE_DYNAMIC_STATE_CREATE_INFO };
        dynamic.dynamicStateCount = 2;
        dynamic.pDynamicStates = dynamicStates;

        // Dynamic rendering, as NVRHI's framebuffers: their formats.
        std::vector<VkFormat> colorFormats;
        for (nvrhi::Format format : d.framebufferInfo.colorFormats)
            colorFormats.push_back(nvrhi::vulkan::convertFormat(format));
        VkPipelineRenderingCreateInfo rendering{ VK_STRUCTURE_TYPE_PIPELINE_RENDERING_CREATE_INFO };
        rendering.colorAttachmentCount = uint32_t(colorFormats.size());
        rendering.pColorAttachmentFormats = colorFormats.data();
        if (d.framebufferInfo.depthFormat != nvrhi::Format::UNKNOWN)
        {
            rendering.depthAttachmentFormat = nvrhi::vulkan::convertFormat(d.framebufferInfo.depthFormat);
            if (nvrhi::getFormatInfo(d.framebufferInfo.depthFormat).hasStencil)
                rendering.stencilAttachmentFormat = rendering.depthAttachmentFormat;
        }

        VkGraphicsPipelineCreateInfo pipelineInfo{ VK_STRUCTURE_TYPE_GRAPHICS_PIPELINE_CREATE_INFO };
        pipelineInfo.pNext = &rendering;
        pipelineInfo.flags = pipelineFlags;
        pipelineInfo.stageCount = 2;
        pipelineInfo.pStages = stages;
        pipelineInfo.pVertexInputState = &vertexInput;
        pipelineInfo.pInputAssemblyState = &inputAssembly;
        pipelineInfo.pViewportState = &viewport;
        pipelineInfo.pRasterizationState = &rasterization;
        pipelineInfo.pMultisampleState = &multisample;
        pipelineInfo.pDepthStencilState = &depthStencil;
        pipelineInfo.pColorBlendState = &colorBlend;
        pipelineInfo.pDynamicState = &dynamic;
        pipelineInfo.layout = objects.pipelineLayout;
        if (VULKAN_HPP_DEFAULT_DISPATCHER.vkCreateGraphicsPipelines(device, VK_NULL_HANDLE, 1, &pipelineInfo, nullptr, &objects.pipeline) != VK_SUCCESS)
        {
            donut::log::error("Cannot create the pipeline");
            return false;
        }
        return true;
    }

    // The barriers a raw pass's descriptors need (through NVRHI's state tracking): constant
    // buffers and textures as shader resources.
    static void SetRawDescriptorStates(nvrhi::ICommandList* commandList, const RawDescriptor& d)
    {
        if (d.buffer)
            commandList->setBufferState(d.buffer, nvrhi::ResourceStates::ConstantBuffer);
        if (d.texture)
            commandList->setTextureState(d.texture, nvrhi::AllSubresources, nvrhi::ResourceStates::ShaderResource);
    }

    // Starts a raw pass on NVRHI's command list: NVRHI's own state cleared (its next draw binds
    // everything anew), the barriers for the framebuffer and its draws' buffers (what else they read
    // the caller has set) committed outside the rendering scope, then the framebuffer's rendering
    // scope (its contents loaded and stored), NVRHI's viewport (y flipped, as its pipelines draw) and
    // the pipeline. Returns the command buffer; EndRawPass ends the scope.
    static VkCommandBuffer BeginRawPass(nvrhi::ICommandList* commandList, nvrhi::IFramebuffer* framebuffer,
        const std::vector<const RawDraw*>& draws, VkPipeline pipeline)
    {
        const nvrhi::FramebufferDesc& fbDesc = framebuffer->getDesc();
        for (const auto& attachment : fbDesc.colorAttachments)
            commandList->setTextureState(attachment.texture, attachment.subresources, nvrhi::ResourceStates::RenderTarget);
        if (fbDesc.depthAttachment.valid())
            commandList->setTextureState(fbDesc.depthAttachment.texture, fbDesc.depthAttachment.subresources,
                nvrhi::ResourceStates::DepthWrite);
        for (const RawDraw* draw : draws)
        {
            commandList->setBufferState(draw->vertexBuffer, nvrhi::ResourceStates::VertexBuffer);
            commandList->setBufferState(draw->indexBuffer, nvrhi::ResourceStates::IndexBuffer);
        }
        commandList->commitBarriers();

        VkCommandBuffer cmd = commandList->getNativeObject(nvrhi::ObjectTypes::VK_CommandBuffer);
        const nvrhi::FramebufferInfoEx& info = framebuffer->getFramebufferInfo();
        std::vector<VkRenderingAttachmentInfo> colorAttachments;
        for (const auto& attachment : fbDesc.colorAttachments)
        {
            VkRenderingAttachmentInfo a{ VK_STRUCTURE_TYPE_RENDERING_ATTACHMENT_INFO };
            a.imageView = vkHandleFrom<VkImageView>(attachment.texture->getNativeView(nvrhi::ObjectTypes::VK_ImageView, attachment.format,
                attachment.subresources, nvrhi::TextureDimension::Texture2D));
            a.imageLayout = VK_IMAGE_LAYOUT_COLOR_ATTACHMENT_OPTIMAL;
            a.loadOp = VK_ATTACHMENT_LOAD_OP_LOAD;
            a.storeOp = VK_ATTACHMENT_STORE_OP_STORE;
            colorAttachments.push_back(a);
        }
        VkRenderingAttachmentInfo depthAttachment{ VK_STRUCTURE_TYPE_RENDERING_ATTACHMENT_INFO };
        bool hasStencil = false;
        if (fbDesc.depthAttachment.valid())
        {
            depthAttachment.imageView = vkHandleFrom<VkImageView>(fbDesc.depthAttachment.texture->getNativeView(nvrhi::ObjectTypes::VK_ImageView,
                fbDesc.depthAttachment.format, fbDesc.depthAttachment.subresources, nvrhi::TextureDimension::Texture2D));
            depthAttachment.imageLayout = VK_IMAGE_LAYOUT_DEPTH_STENCIL_ATTACHMENT_OPTIMAL;
            depthAttachment.loadOp = VK_ATTACHMENT_LOAD_OP_LOAD;
            depthAttachment.storeOp = VK_ATTACHMENT_STORE_OP_STORE;
            hasStencil = nvrhi::getFormatInfo(fbDesc.depthAttachment.texture->getDesc().format).hasStencil;
        }
        VkRenderingInfo rendering{ VK_STRUCTURE_TYPE_RENDERING_INFO };
        rendering.renderArea.extent = { info.width, info.height };
        rendering.layerCount = 1;
        rendering.colorAttachmentCount = uint32_t(colorAttachments.size());
        rendering.pColorAttachments = colorAttachments.data();
        rendering.pDepthAttachment = fbDesc.depthAttachment.valid() ? &depthAttachment : nullptr;
        rendering.pStencilAttachment = hasStencil ? &depthAttachment : nullptr;
        VULKAN_HPP_DEFAULT_DISPATCHER.vkCmdBeginRendering(cmd, &rendering);

        const VkViewport viewport{ 0.f, float(info.height), float(info.width), -float(info.height), 0.f, 1.f };
        VULKAN_HPP_DEFAULT_DISPATCHER.vkCmdSetViewport(cmd, 0, 1, &viewport);
        const VkRect2D scissor{ { 0, 0 }, { info.width, info.height } };
        VULKAN_HPP_DEFAULT_DISPATCHER.vkCmdSetScissor(cmd, 0, 1, &scissor);
        VULKAN_HPP_DEFAULT_DISPATCHER.vkCmdBindPipeline(cmd, VK_PIPELINE_BIND_POINT_GRAPHICS, pipeline);
        return cmd;
    }

    // A raw pass's indexed draw: its vertex and index buffers (R16_UINT indices, else 32-bit).
    static void RawDrawIndexed(VkCommandBuffer cmd, const RawDraw& draw)
    {
        const VkBuffer vertexBuffer = vkHandleFrom<VkBuffer>(draw.vertexBuffer->getNativeObject(nvrhi::ObjectTypes::VK_Buffer));
        const VkDeviceSize offset = 0;
        VULKAN_HPP_DEFAULT_DISPATCHER.vkCmdBindVertexBuffers(cmd, 0, 1, &vertexBuffer, &offset);
        VULKAN_HPP_DEFAULT_DISPATCHER.vkCmdBindIndexBuffer(cmd, vkHandleFrom<VkBuffer>(draw.indexBuffer->getNativeObject(nvrhi::ObjectTypes::VK_Buffer)), 0,
            draw.indexBuffer->getDesc().format == nvrhi::Format::R16_UINT ? VK_INDEX_TYPE_UINT16 : VK_INDEX_TYPE_UINT32);
        VULKAN_HPP_DEFAULT_DISPATCHER.vkCmdDrawIndexed(cmd, draw.indexCount, 1, 0, 0, 0);
    }
#endif

    static void InitRawGraphicsPipelineDesc(RawGraphicsPipelineDesc& d, nvrhi::IShader* vertexShader, nvrhi::IShader* pixelShader,
        nvrhi::IInputLayout* inputLayout, nvrhi::IFramebuffer* framebuffer, int cullMode, int frontCounterClockwise,
        int depthTest, int depthWrite, int depthFunc)
    {
        d.vertexShader = vertexShader;
        d.pixelShader = pixelShader;
        d.inputLayout = inputLayout;
        d.framebufferInfo = framebuffer->getFramebufferInfo();
        d.cullMode = static_cast<nvrhi::RasterCullMode>(cullMode);
        d.frontCounterClockwise = frontCounterClockwise != 0;
        d.depthTest = depthTest != 0;
        d.depthWrite = depthWrite != 0;
        d.depthFunc = static_cast<nvrhi::ComparisonFunc>(depthFunc);
    }

    // A graphics pipeline of a vertex and a pixel shader whose descriptors are pushed with each
    // draw (VK_KHR_push_descriptor), for framebuffers like framebuffer: its vertex input from
    // inputLayout (attribute i at location i, one vertex buffer), triangle lists, its cull mode
    // (RasterCullMode) and winding, depth test, write and comparison (ComparisonFunc), no
    // blending. Add its bindings (Donut_AddPushDescriptorBinding), then build it
    // (Donut_BuildPushDescriptorPipeline). Null without push descriptors (Donut_HasPushDescriptors).
    // Release it with Donut_ReleaseObject.
    DONUT_API PushDescriptorPipeline* Donut_CreatePushDescriptorPipeline(App* app, nvrhi::IShader* vertexShader, nvrhi::IShader* pixelShader,
        nvrhi::IInputLayout* inputLayout, nvrhi::IFramebuffer* framebuffer, int cullMode, int frontCounterClockwise,
        int depthTest, int depthWrite, int depthFunc)
    {
        if (!Donut_HasPushDescriptors(app) || !vertexShader || !pixelShader || !framebuffer)
            return nullptr;
        auto pipeline = std::make_shared<PushDescriptorPipeline>();
        pipeline->objects.app = app;
        InitRawGraphicsPipelineDesc(pipeline->desc, vertexShader, pixelShader, inputLayout, framebuffer, cullMode,
            frontCounterClockwise, depthTest, depthWrite, depthFunc);
        return app->OwnObject(pipeline);
    }

    // A binding of its set (set 0): its number (the shader's [[vk::binding(n)]]), its
    // RawDescriptorType, the stages that see it (ShaderType bits).
    DONUT_API void Donut_AddPushDescriptorBinding(PushDescriptorPipeline* pushDescriptorPipeline, int binding, int type, int shaderType)
    {
        pushDescriptorPipeline->bindings.push_back({ binding, type, shaderType });
    }

    // Creates the set layout (with VK_DESCRIPTOR_SET_LAYOUT_CREATE_PUSH_DESCRIPTOR_BIT_KHR: no
    // descriptor set is ever allocated for it), the pipeline layout and the pipeline. Returns 0 (after
    // logging why) on failure.
    DONUT_API int Donut_BuildPushDescriptorPipeline(PushDescriptorPipeline* pushDescriptorPipeline)
    {
#if DONUT_WITH_VULKAN
        PushDescriptorPipeline* p = pushDescriptorPipeline;
        return CreateRawGraphicsPipeline(p->objects, p->desc, { p->bindings }, VK_DESCRIPTOR_SET_LAYOUT_CREATE_PUSH_DESCRIPTOR_BIT_KHR, 0)
            ? 1 : 0;
#else
        return 0;
#endif
    }

    // Starts recording draws into framebuffer (one like the pipeline's) with commandList: the
    // pushes and draws up to Donut_EndPushDescriptorPass, which records them.
    DONUT_API void Donut_BeginPushDescriptorPass(PushDescriptorPipeline* pushDescriptorPipeline, nvrhi::ICommandList* commandList,
        nvrhi::IFramebuffer* framebuffer)
    {
        PushDescriptorPipeline* p = pushDescriptorPipeline;
        p->commandList = commandList;
        p->framebuffer = framebuffer;
        p->pushed.clear();
        p->draws.clear();
    }

    // Pushes a descriptor for the next draws: a constant buffer (a static one: a volatile one has
    // no fixed place) at a RawDescriptor_ConstantBuffer binding.
    DONUT_API void Donut_PushDescriptorBuffer(PushDescriptorPipeline* pushDescriptorPipeline, int binding, nvrhi::IBuffer* buffer)
    {
        RawDescriptor& d = pushDescriptorPipeline->pushed[binding];
        d = {};
        d.binding = binding;
        d.type = RawDescriptor_ConstantBuffer;
        d.buffer = buffer;
    }

    // Same, a texture (all of it) and a sampler: at a RawDescriptor_TextureSampler binding both, at
    // a RawDescriptor_Texture one the texture, at a RawDescriptor_Sampler one the sampler.
    DONUT_API void Donut_PushDescriptorTexture(PushDescriptorPipeline* pushDescriptorPipeline, int binding, nvrhi::ITexture* texture,
        nvrhi::ISampler* sampler)
    {
        int type = RawDescriptor_TextureSampler;
        for (const auto& b : pushDescriptorPipeline->bindings)
        {
            if (b.binding == binding)
                type = b.type;
        }
        RawDescriptor& d = pushDescriptorPipeline->pushed[binding];
        d = {};
        d.binding = binding;
        d.type = type;
        d.texture = texture;
        d.sampler = sampler;
    }

    // An indexed draw (triangle list, from index 0 and vertex 0) of a vertex buffer with an index
    // buffer (R16_UINT indices, else 32-bit), with the descriptors pushed so far: pushed into the
    // command buffer (vkCmdPushDescriptorSetKHR) right before the draw.
    DONUT_API void Donut_PushDescriptorDrawIndexed(PushDescriptorPipeline* pushDescriptorPipeline, nvrhi::IBuffer* vertexBuffer,
        nvrhi::IBuffer* indexBuffer, int indexCount)
    {
        PushDescriptorPipeline* p = pushDescriptorPipeline;
        PushDescriptorPipeline::Draw draw;
        for (const auto& [binding, descriptor] : p->pushed)
            draw.descriptors.push_back(descriptor);
        draw.vertexBuffer = vertexBuffer;
        draw.indexBuffer = indexBuffer;
        draw.indexCount = uint32_t(indexCount);
        p->draws.push_back(std::move(draw));
    }

    // Records the pass (BeginRawPass: barriers, the framebuffer's rendering scope, the pipeline),
    // then per draw its descriptors pushed and the draw.
    DONUT_API void Donut_EndPushDescriptorPass(PushDescriptorPipeline* pushDescriptorPipeline)
    {
        PushDescriptorPipeline* p = pushDescriptorPipeline;
#if DONUT_WITH_VULKAN
        nvrhi::ICommandList* commandList = p->commandList;
        if (commandList && p->framebuffer && p->objects.pipeline != VK_NULL_HANDLE)
        {
            commandList->clearState();
            std::vector<const RawDraw*> draws;
            for (const auto& draw : p->draws)
            {
                draws.push_back(&draw);
                for (const auto& d : draw.descriptors)
                    SetRawDescriptorStates(commandList, d);
            }
            VkCommandBuffer cmd = BeginRawPass(commandList, p->framebuffer, draws, p->objects.pipeline);
            for (const auto& draw : p->draws)
            {
                // The descriptors: no set; dstSet is ignored for pushes.
                std::vector<VkDescriptorBufferInfo> bufferInfos(draw.descriptors.size());
                std::vector<VkDescriptorImageInfo> imageInfos(draw.descriptors.size());
                std::vector<VkWriteDescriptorSet> writes;
                for (size_t i = 0; i < draw.descriptors.size(); i++)
                {
                    const auto& d = draw.descriptors[i];
                    VkWriteDescriptorSet write{ VK_STRUCTURE_TYPE_WRITE_DESCRIPTOR_SET };
                    write.dstBinding = uint32_t(d.binding);
                    write.descriptorCount = 1;
                    write.descriptorType = ConvertRawDescriptorType(d.type);
                    if (d.type == RawDescriptor_ConstantBuffer)
                    {
                        bufferInfos[i] = { vkHandleFrom<VkBuffer>(d.buffer->getNativeObject(nvrhi::ObjectTypes::VK_Buffer)), 0, VK_WHOLE_SIZE };
                        write.pBufferInfo = &bufferInfos[i];
                    }
                    else
                    {
                        if (d.texture)
                            imageInfos[i].imageView = vkHandleFrom<VkImageView>(d.texture->getNativeView(nvrhi::ObjectTypes::VK_ImageView));
                        if (d.sampler)
                            imageInfos[i].sampler = vkHandleFrom<VkSampler>(d.sampler->getNativeObject(nvrhi::ObjectTypes::VK_Sampler));
                        imageInfos[i].imageLayout = VK_IMAGE_LAYOUT_SHADER_READ_ONLY_OPTIMAL;
                        write.pImageInfo = &imageInfos[i];
                    }
                    writes.push_back(write);
                }
                VULKAN_HPP_DEFAULT_DISPATCHER.vkCmdPushDescriptorSetKHR(cmd, VK_PIPELINE_BIND_POINT_GRAPHICS,
                    p->objects.pipelineLayout, 0, uint32_t(writes.size()), writes.data());
                RawDrawIndexed(cmd, draw);
            }
            VULKAN_HPP_DEFAULT_DISPATCHER.vkCmdEndRendering(cmd);
        }
#endif
        p->commandList = nullptr;
        p->framebuffer = nullptr;
        p->pushed.clear();
        p->draws.clear();
    }

    // --- Descriptor buffers (VK_EXT_descriptor_buffer) ----------------------------------------

    // Non-zero if descriptor sets can live in buffers (Vulkan's VK_EXT_descriptor_buffer, its
    // descriptorBuffer feature on, for apps created with AppOption_DescriptorBuffers):
    // Donut_CreateDescriptorBufferPipeline. Not D3D (whose descriptor heaps are NVRHI's).
    DONUT_API int Donut_HasDescriptorBuffers(App* app)
    {
        return app->descriptorBuffers ? 1 : 0;
    }

#if DONUT_WITH_VULKAN
    static VkPhysicalDeviceDescriptorBufferPropertiesEXT GetDescriptorBufferProperties(App* app)
    {
        VkPhysicalDeviceDescriptorBufferPropertiesEXT properties{ VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_DESCRIPTOR_BUFFER_PROPERTIES_EXT };
        VkPhysicalDeviceProperties2 properties2{ VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_PROPERTIES_2 };
        properties2.pNext = &properties;
        VULKAN_HPP_DEFAULT_DISPATCHER.vkGetPhysicalDeviceProperties2(
            DeviceManagerVKAccess::PhysicalDevice(static_cast<DeviceManager_VK*>(app->deviceManager.get())), &properties2);
        return properties;
    }
#endif

    // How many descriptor buffers a pass can bind with resource descriptors
    // (maxResourceDescriptorBufferBindings); 0 without descriptor buffers.
    DONUT_API int Donut_GetMaxResourceDescriptorBufferBindings(App* app)
    {
#if DONUT_WITH_VULKAN
        if (app->descriptorBuffers)
            return int(GetDescriptorBufferProperties(app).maxResourceDescriptorBufferBindings);
#endif
        return 0;
    }

    // A buffer of byteSize bytes of descriptors (VK_EXT_descriptor_buffer), resource descriptors
    // and (samplers != 0) sampler ones (combined image samplers included), in host-visible memory
    // the CPU writes them into (Donut_WriteDescriptorBuffer*). Null without descriptor buffers.
    // Release it with Donut_ReleaseObject.
    DONUT_API DescriptorBuffer* Donut_CreateDescriptorBuffer(App* app, int byteSize, int samplers)
    {
#if DONUT_WITH_VULKAN
        if (!app->descriptorBuffers || byteSize <= 0)
            return nullptr;
        auto result = std::make_shared<DescriptorBuffer>();
        result->app = app;
        result->byteSize = size_t(byteSize);
        result->samplers = samplers != 0;
        VkDevice device = app->device()->getNativeObject(nvrhi::ObjectTypes::VK_Device);
        VkBufferCreateInfo bufferInfo{ VK_STRUCTURE_TYPE_BUFFER_CREATE_INFO };
        bufferInfo.size = VkDeviceSize(byteSize);
        bufferInfo.usage = VK_BUFFER_USAGE_RESOURCE_DESCRIPTOR_BUFFER_BIT_EXT | VK_BUFFER_USAGE_SHADER_DEVICE_ADDRESS_BIT
            | (samplers ? VK_BUFFER_USAGE_SAMPLER_DESCRIPTOR_BUFFER_BIT_EXT : 0);
        if (VULKAN_HPP_DEFAULT_DISPATCHER.vkCreateBuffer(device, &bufferInfo, nullptr, &result->buffer) != VK_SUCCESS)
            return nullptr;
        VkMemoryRequirements requirements{};
        VULKAN_HPP_DEFAULT_DISPATCHER.vkGetBufferMemoryRequirements(device, result->buffer, &requirements);
        VkPhysicalDeviceMemoryProperties memoryProperties{};
        VULKAN_HPP_DEFAULT_DISPATCHER.vkGetPhysicalDeviceMemoryProperties(
            DeviceManagerVKAccess::PhysicalDevice(static_cast<DeviceManager_VK*>(app->deviceManager.get())), &memoryProperties);
        const VkMemoryPropertyFlags wanted = VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT | VK_MEMORY_PROPERTY_HOST_COHERENT_BIT;
        uint32_t memoryType = UINT32_MAX;
        for (uint32_t i = 0; i < memoryProperties.memoryTypeCount && memoryType == UINT32_MAX; i++)
        {
            if ((requirements.memoryTypeBits & (1u << i)) != 0 && (memoryProperties.memoryTypes[i].propertyFlags & wanted) == wanted)
                memoryType = i;
        }
        if (memoryType == UINT32_MAX)
            return nullptr;
        VkMemoryAllocateFlagsInfo flagsInfo{ VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_FLAGS_INFO };
        flagsInfo.flags = VK_MEMORY_ALLOCATE_DEVICE_ADDRESS_BIT;
        VkMemoryAllocateInfo allocateInfo{ VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO };
        allocateInfo.pNext = &flagsInfo;
        allocateInfo.allocationSize = requirements.size;
        allocateInfo.memoryTypeIndex = memoryType;
        if (VULKAN_HPP_DEFAULT_DISPATCHER.vkAllocateMemory(device, &allocateInfo, nullptr, &result->memory) != VK_SUCCESS
            || VULKAN_HPP_DEFAULT_DISPATCHER.vkBindBufferMemory(device, result->buffer, result->memory, 0) != VK_SUCCESS
            || VULKAN_HPP_DEFAULT_DISPATCHER.vkMapMemory(device, result->memory, 0, VK_WHOLE_SIZE, 0,
                reinterpret_cast<void**>(&result->mapped)) != VK_SUCCESS)
            return nullptr;
        memset(result->mapped, 0, size_t(byteSize));
        VkBufferDeviceAddressInfo addressInfo{ VK_STRUCTURE_TYPE_BUFFER_DEVICE_ADDRESS_INFO };
        addressInfo.buffer = result->buffer;
        result->address = VULKAN_HPP_DEFAULT_DISPATCHER.vkGetBufferDeviceAddress(device, &addressInfo);
        return app->OwnObject(result);
#else
        return nullptr;
#endif
    }

    // A graphics pipeline of a vertex and a pixel shader whose descriptor sets live in descriptor
    // buffers (VK_EXT_descriptor_buffer), for framebuffers like framebuffer; its states as
    // Donut_CreatePushDescriptorPipeline's. Add its sets (Donut_AddDescriptorBufferSet), then build
    // it (Donut_BuildDescriptorBufferPipeline). Null without descriptor buffers. Release it with
    // Donut_ReleaseObject.
    DONUT_API DescriptorBufferPipeline* Donut_CreateDescriptorBufferPipeline(App* app, nvrhi::IShader* vertexShader, nvrhi::IShader* pixelShader,
        nvrhi::IInputLayout* inputLayout, nvrhi::IFramebuffer* framebuffer, int cullMode, int frontCounterClockwise,
        int depthTest, int depthWrite, int depthFunc)
    {
        if (!app->descriptorBuffers || !vertexShader || !pixelShader || !framebuffer)
            return nullptr;
        auto pipeline = std::make_shared<DescriptorBufferPipeline>();
        pipeline->objects.app = app;
        InitRawGraphicsPipelineDesc(pipeline->desc, vertexShader, pixelShader, inputLayout, framebuffer, cullMode,
            frontCounterClockwise, depthTest, depthWrite, depthFunc);
        return app->OwnObject(pipeline);
    }

    // The next set (sets are numbered from 0 in the order added): one binding, binding 0 (the
    // shader's [[vk::binding(0, set)]]), of a RawDescriptorType, seen by the stages in shaderType
    // (ShaderType bits).
    DONUT_API void Donut_AddDescriptorBufferSet(DescriptorBufferPipeline* descriptorBufferPipeline, int type, int shaderType)
    {
        descriptorBufferPipeline->sets.push_back({ 0, type, shaderType });
    }

    // Creates the set layouts (with VK_DESCRIPTOR_SET_LAYOUT_CREATE_DESCRIPTOR_BUFFER_BIT_EXT), the
    // pipeline layout and the pipeline (VK_PIPELINE_CREATE_DESCRIPTOR_BUFFER_BIT_EXT), and finds
    // each set's size in a descriptor buffer (vkGetDescriptorSetLayoutSizeEXT, aligned to
    // descriptorBufferOffsetAlignment) and its binding's offset. Returns 0 (after logging why) on
    // failure.
    DONUT_API int Donut_BuildDescriptorBufferPipeline(DescriptorBufferPipeline* descriptorBufferPipeline)
    {
#if DONUT_WITH_VULKAN
        DescriptorBufferPipeline* p = descriptorBufferPipeline;
        std::vector<std::vector<RawBinding>> sets;
        for (const auto& set : p->sets)
            sets.push_back({ set });
        if (!CreateRawGraphicsPipeline(p->objects, p->desc, sets, VK_DESCRIPTOR_SET_LAYOUT_CREATE_DESCRIPTOR_BUFFER_BIT_EXT,
                VK_PIPELINE_CREATE_DESCRIPTOR_BUFFER_BIT_EXT))
            return 0;
        VkDevice device = p->objects.app->device()->getNativeObject(nvrhi::ObjectTypes::VK_Device);
        const VkDeviceSize alignment = GetDescriptorBufferProperties(p->objects.app).descriptorBufferOffsetAlignment;
        for (VkDescriptorSetLayout setLayout : p->objects.setLayouts)
        {
            VkDeviceSize size = 0;
            VULKAN_HPP_DEFAULT_DISPATCHER.vkGetDescriptorSetLayoutSizeEXT(device, setLayout, &size);
            p->setSizes.push_back((size + alignment - 1) & ~(alignment - 1));
            VkDeviceSize offset = 0;
            VULKAN_HPP_DEFAULT_DISPATCHER.vkGetDescriptorSetLayoutBindingOffsetEXT(device, setLayout, 0, &offset);
            p->bindingOffsets.push_back(offset);
        }
        return 1;
#else
        return 0;
#endif
    }

    // A set's size in a descriptor buffer (bytes, aligned to where sets can start): the offset of
    // the next element in a buffer holding several of them.
    DONUT_API int Donut_GetDescriptorBufferSetSize(DescriptorBufferPipeline* descriptorBufferPipeline, int set)
    {
        const auto& sizes = descriptorBufferPipeline->setSizes;
        return set >= 0 && size_t(set) < sizes.size() ? int(sizes[set]) : 0;
    }

#if DONUT_WITH_VULKAN
    // Writes a descriptor (vkGetDescriptorEXT) for set's binding at element (byte offset element *
    // the set's size) of a descriptor buffer.
    static void WriteDescriptorBufferElement(DescriptorBuffer* descriptorBuffer, DescriptorBufferPipeline* pipeline, int set,
        int element, const RawDescriptor& descriptor)
    {
        DescriptorBuffer* b = descriptorBuffer;
        if (set < 0 || size_t(set) >= pipeline->setSizes.size() || element < 0)
            return;
        App* app = b->app;
        const VkPhysicalDeviceDescriptorBufferPropertiesEXT properties = GetDescriptorBufferProperties(app);
        const size_t offset = size_t(element) * size_t(pipeline->setSizes[set]) + size_t(pipeline->bindingOffsets[set]);
        VkDescriptorGetInfoEXT info{ VK_STRUCTURE_TYPE_DESCRIPTOR_GET_INFO_EXT };
        info.type = ConvertRawDescriptorType(descriptor.type);
        VkDescriptorAddressInfoEXT addressInfo{ VK_STRUCTURE_TYPE_DESCRIPTOR_ADDRESS_INFO_EXT };
        VkDescriptorImageInfo imageInfo{};
        VkSampler sampler = VK_NULL_HANDLE;
        size_t size = 0;
        switch (descriptor.type)
        {
        case RawDescriptor_ConstantBuffer:
            addressInfo.address = descriptor.buffer->getGpuVirtualAddress();
            addressInfo.range = descriptor.buffer->getDesc().byteSize;
            addressInfo.format = VK_FORMAT_UNDEFINED;
            info.data.pUniformBuffer = &addressInfo;
            size = properties.uniformBufferDescriptorSize;
            break;
        case RawDescriptor_Sampler:
            sampler = vkHandleFrom<VkSampler>(descriptor.sampler->getNativeObject(nvrhi::ObjectTypes::VK_Sampler));
            info.data.pSampler = &sampler;
            size = properties.samplerDescriptorSize;
            break;
        default:
            if (descriptor.texture)
                imageInfo.imageView = vkHandleFrom<VkImageView>(descriptor.texture->getNativeView(nvrhi::ObjectTypes::VK_ImageView));
            if (descriptor.sampler)
                imageInfo.sampler = vkHandleFrom<VkSampler>(descriptor.sampler->getNativeObject(nvrhi::ObjectTypes::VK_Sampler));
            imageInfo.imageLayout = VK_IMAGE_LAYOUT_SHADER_READ_ONLY_OPTIMAL;
            if (descriptor.type == RawDescriptor_TextureSampler)
            {
                info.data.pCombinedImageSampler = &imageInfo;
                size = properties.combinedImageSamplerDescriptorSize;
            }
            else
            {
                info.data.pSampledImage = &imageInfo;
                size = properties.sampledImageDescriptorSize;
            }
            break;
        }
        if (offset + size > b->byteSize)
        {
            donut::log::error("Descriptor buffer element %d of set %d is past the buffer's end", element, set);
            return;
        }
        VkDevice device = app->device()->getNativeObject(nvrhi::ObjectTypes::VK_Device);
        VULKAN_HPP_DEFAULT_DISPATCHER.vkGetDescriptorEXT(device, &info, size, b->mapped + offset);
        b->descriptors.push_back(descriptor);
    }
#endif

    // Writes a constant buffer's descriptor (its device address and size: a static buffer) for
    // set's binding (a RawDescriptor_ConstantBuffer one) of descriptorBufferPipeline at element of the buffer (byte
    // offset element * Donut_GetDescriptorBufferSetSize(set)).
    DONUT_API void Donut_WriteDescriptorBufferConstantBuffer(DescriptorBuffer* descriptorBuffer, DescriptorBufferPipeline* descriptorBufferPipeline,
        int set, int element, nvrhi::IBuffer* buffer)
    {
#if DONUT_WITH_VULKAN
        RawDescriptor d;
        d.type = RawDescriptor_ConstantBuffer;
        d.buffer = buffer;
        WriteDescriptorBufferElement(descriptorBuffer, descriptorBufferPipeline, set, element, d);
#endif
    }

    // Same, a texture (all of it) and a sampler, for a RawDescriptor_TextureSampler binding (both),
    // a RawDescriptor_Texture or a RawDescriptor_Sampler one.
    DONUT_API void Donut_WriteDescriptorBufferTexture(DescriptorBuffer* descriptorBuffer, DescriptorBufferPipeline* descriptorBufferPipeline,
        int set, int element, nvrhi::ITexture* texture, nvrhi::ISampler* sampler)
    {
#if DONUT_WITH_VULKAN
        if (set < 0 || size_t(set) >= descriptorBufferPipeline->sets.size())
            return;
        RawDescriptor d;
        d.type = descriptorBufferPipeline->sets[set].type;
        d.texture = texture;
        d.sampler = sampler;
        WriteDescriptorBufferElement(descriptorBuffer, descriptorBufferPipeline, set, element, d);
#endif
    }

    // Starts recording draws into framebuffer (one like the pipeline's) with commandList: the
    // bindings, offsets and draws up to Donut_EndDescriptorBufferPass, which records them.
    DONUT_API void Donut_BeginDescriptorBufferPass(DescriptorBufferPipeline* descriptorBufferPipeline, nvrhi::ICommandList* commandList,
        nvrhi::IFramebuffer* framebuffer)
    {
        DescriptorBufferPipeline* p = descriptorBufferPipeline;
        p->commandList = commandList;
        p->framebuffer = framebuffer;
        p->boundBuffers.clear();
        p->setOffsets.assign(p->sets.size(), { -1, 0 });
        p->draws.clear();
    }

    // Binds a descriptor buffer for the pass, as the next index (from 0;
    // vkCmdBindDescriptorBuffersEXT binds them all at the pass's start).
    DONUT_API void Donut_BindDescriptorBuffer(DescriptorBufferPipeline* descriptorBufferPipeline, DescriptorBuffer* descriptorBuffer)
    {
        DescriptorBufferPipeline* p = descriptorBufferPipeline;
        auto shared = p->objects.app->SharedObject<DescriptorBuffer>(descriptorBuffer);
        if (shared)
            p->boundBuffers.push_back(shared);
    }

    // Where set's descriptors are for the next draws: in the bufferIndex-th bound descriptor buffer,
    // at element (byte offset element * Donut_GetDescriptorBufferSetSize(set))
    // (vkCmdSetDescriptorBufferOffsetsEXT).
    DONUT_API void Donut_SetDescriptorBufferOffset(DescriptorBufferPipeline* descriptorBufferPipeline, int set, int bufferIndex, int element)
    {
        DescriptorBufferPipeline* p = descriptorBufferPipeline;
        if (set < 0 || size_t(set) >= p->setOffsets.size())
            return;
        p->setOffsets[set] = { bufferIndex, uint64_t(element) * p->setSizes[set] };
    }

    // An indexed draw (triangle list, from index 0 and vertex 0) of a vertex buffer with an index
    // buffer (R16_UINT indices, else 32-bit), with the sets where they are so far.
    DONUT_API void Donut_DescriptorBufferDrawIndexed(DescriptorBufferPipeline* descriptorBufferPipeline, nvrhi::IBuffer* vertexBuffer,
        nvrhi::IBuffer* indexBuffer, int indexCount)
    {
        DescriptorBufferPipeline* p = descriptorBufferPipeline;
        DescriptorBufferPipeline::Draw draw;
        draw.setOffsets = p->setOffsets;
        draw.vertexBuffer = vertexBuffer;
        draw.indexBuffer = indexBuffer;
        draw.indexCount = uint32_t(indexCount);
        p->draws.push_back(std::move(draw));
    }

    // Records the pass: barriers for what the bound descriptor buffers' descriptors point at,
    // BeginRawPass (the framebuffer's rendering scope, the pipeline), the descriptor buffers bound
    // (vkCmdBindDescriptorBuffersEXT), then per draw each set's buffer and offset
    // (vkCmdSetDescriptorBufferOffsetsEXT) and the draw.
    DONUT_API void Donut_EndDescriptorBufferPass(DescriptorBufferPipeline* descriptorBufferPipeline)
    {
        DescriptorBufferPipeline* p = descriptorBufferPipeline;
#if DONUT_WITH_VULKAN
        nvrhi::ICommandList* commandList = p->commandList;
        if (commandList && p->framebuffer && p->objects.pipeline != VK_NULL_HANDLE)
        {
            commandList->clearState();
            for (const auto& buffer : p->boundBuffers)
            {
                for (const auto& d : buffer->descriptors)
                    SetRawDescriptorStates(commandList, d);
            }
            std::vector<const RawDraw*> draws;
            for (const auto& draw : p->draws)
                draws.push_back(&draw);
            VkCommandBuffer cmd = BeginRawPass(commandList, p->framebuffer, draws, p->objects.pipeline);

            std::vector<VkDescriptorBufferBindingInfoEXT> bindings;
            for (const auto& buffer : p->boundBuffers)
            {
                VkDescriptorBufferBindingInfoEXT binding{ VK_STRUCTURE_TYPE_DESCRIPTOR_BUFFER_BINDING_INFO_EXT };
                binding.address = buffer->address;
                binding.usage = VK_BUFFER_USAGE_RESOURCE_DESCRIPTOR_BUFFER_BIT_EXT
                    | (buffer->samplers ? VK_BUFFER_USAGE_SAMPLER_DESCRIPTOR_BUFFER_BIT_EXT : 0);
                bindings.push_back(binding);
            }
            if (!bindings.empty())
                VULKAN_HPP_DEFAULT_DISPATCHER.vkCmdBindDescriptorBuffersEXT(cmd, uint32_t(bindings.size()), bindings.data());
            for (const auto& draw : p->draws)
            {
                for (size_t set = 0; set < draw.setOffsets.size(); set++)
                {
                    if (draw.setOffsets[set].first < 0)
                        continue;
                    const uint32_t bufferIndex = uint32_t(draw.setOffsets[set].first);
                    const VkDeviceSize offset = draw.setOffsets[set].second;
                    VULKAN_HPP_DEFAULT_DISPATCHER.vkCmdSetDescriptorBufferOffsetsEXT(cmd, VK_PIPELINE_BIND_POINT_GRAPHICS,
                        p->objects.pipelineLayout, uint32_t(set), 1, &bufferIndex, &offset);
                }
                RawDrawIndexed(cmd, draw);
            }
            VULKAN_HPP_DEFAULT_DISPATCHER.vkCmdEndRendering(cmd);
        }
#endif
        p->commandList = nullptr;
        p->framebuffer = nullptr;
        p->boundBuffers.clear();
        p->draws.clear();
    }

    // Non-zero if shaders can reach buffers through their device addresses (Vulkan's
    // bufferDeviceAddress, which Donut enables where the device has it; every NVRHI buffer then has
    // one): Donut_CopyBufferDeviceAddress. Not D3D12 or D3D11, whose shaders have no pointers.
    DONUT_API int Donut_HasBufferDeviceAddress(App* app)
    {
#if DONUT_WITH_VULKAN
        App* a = app;
        if (a->device()->getGraphicsAPI() == nvrhi::GraphicsAPI::VULKAN)
        {
            VkPhysicalDeviceVulkan12Features features12{ VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_VULKAN_1_2_FEATURES };
            VkPhysicalDeviceFeatures2 features2{ VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_FEATURES_2 };
            features2.pNext = &features12;
            VULKAN_HPP_DEFAULT_DISPATCHER.vkGetPhysicalDeviceFeatures2(
                DeviceManagerVKAccess::PhysicalDevice(static_cast<DeviceManager_VK*>(a->deviceManager.get())), &features2);
            return features12.bufferDeviceAddress == VK_TRUE ? 1 : 0;
        }
#endif
        return 0;
    }

    // A buffer's device address (a GPU pointer, uint64) into the 8 bytes at dst (e.g. Ref of an
    // array element: push constants or data written to a buffer, for shaders to load and store
    // through with vk::RawBufferLoad / vk::RawBufferStore). Requires Donut_HasBufferDeviceAddress.
    DONUT_API void Donut_CopyBufferDeviceAddress(nvrhi::IBuffer* buffer, void* dst)
    {
        const uint64_t address = buffer->getGpuVirtualAddress();
        memcpy(dst, &address, sizeof(address));
    }

    // The state a buffer must be in for what comes next (ResourceState bits), with a barrier from
    // what it was in (placed by Donut_CommitBarriers or the next draw or dispatch): for accesses
    // NVRHI doesn't see, e.g. through device addresses.
    DONUT_API void Donut_SetBufferState(nvrhi::ICommandList* commandList, nvrhi::IBuffer* buffer, int state)
    {
        commandList->setBufferState(buffer, static_cast<nvrhi::ResourceStates>(state));
    }

    // Places the barriers that Donut_SetBufferState asked for.
    DONUT_API void Donut_CommitBarriers(nvrhi::ICommandList* commandList)
    {
        commandList->commitBarriers();
    }

    // A barrier between the draws or dispatches before and after that write and read a UAV
    // texture: NVRHI only places one where the texture is bound anew.
    DONUT_API void Donut_UavBarrier(nvrhi::ICommandList* commandList, nvrhi::ITexture* texture)
    {
        nvrhi::ICommandList* cl = commandList;
        cl->setTextureState(texture, nvrhi::AllSubresources, nvrhi::ResourceStates::UnorderedAccess);
        cl->commitBarriers();
    }

    // Non-zero if draws can be skipped by a value in a buffer (Donut_CreatePredicationBuffer):
    // D3D12's predication, Vulkan's VK_EXT_conditional_rendering; not D3D11 (whose predicates are
    // queries) or headless apps.
    DONUT_API int Donut_HasConditionalRendering(App* app)
    {
        return app->conditionalRendering ? 1 : 0;
    }

    // count values, each 0 (skip) or not (draw), all 1 at first. Requires
    // Donut_HasConditionalRendering. Returns null on failure.
    DONUT_API PredicationBuffer* Donut_CreatePredicationBuffer(App* app, int count)
    {
        App* a = app;
        if (!a->conditionalRendering || count <= 0)
            return nullptr;
        nvrhi::IDevice* device = a->device();
        auto predication = std::make_shared<PredicationBuffer>();
        predication->api = device->getGraphicsAPI();
        predication->count = static_cast<uint32_t>(count);
        const uint64_t byteSize = sizeof(uint64_t) * predication->count;
        void* mapped = nullptr;
#if DONUT_WITH_DX12
        if (predication->api == nvrhi::GraphicsAPI::D3D12)
        {
            ID3D12Device* d3dDevice = device->getNativeObject(nvrhi::ObjectTypes::D3D12_Device);
            D3D12_HEAP_PROPERTIES heapProperties = {};
            heapProperties.Type = D3D12_HEAP_TYPE_UPLOAD;
            D3D12_RESOURCE_DESC bufferDesc = {};
            bufferDesc.Dimension = D3D12_RESOURCE_DIMENSION_BUFFER;
            bufferDesc.Width = byteSize;
            bufferDesc.Height = 1;
            bufferDesc.DepthOrArraySize = 1;
            bufferDesc.MipLevels = 1;
            bufferDesc.SampleDesc.Count = 1;
            bufferDesc.Layout = D3D12_TEXTURE_LAYOUT_ROW_MAJOR;
            // GENERIC_READ includes PREDICATION.
            if (FAILED(d3dDevice->CreateCommittedResource(&heapProperties, D3D12_HEAP_FLAG_NONE, &bufferDesc,
                    D3D12_RESOURCE_STATE_GENERIC_READ, nullptr, IID_PPV_ARGS(&predication->resource)))
                || FAILED(predication->resource->Map(0, nullptr, &mapped)))
                return nullptr;
        }
#endif
#if DONUT_WITH_VULKAN
        if (predication->api == nvrhi::GraphicsAPI::VULKAN)
        {
            predication->device = device->getNativeObject(nvrhi::ObjectTypes::VK_Device);
            VkBufferCreateInfo bufferInfo = { VK_STRUCTURE_TYPE_BUFFER_CREATE_INFO };
            bufferInfo.size = byteSize;
            bufferInfo.usage = VK_BUFFER_USAGE_CONDITIONAL_RENDERING_BIT_EXT;
            bufferInfo.sharingMode = VK_SHARING_MODE_EXCLUSIVE;
            if (VULKAN_HPP_DEFAULT_DISPATCHER.vkCreateBuffer(predication->device, &bufferInfo, nullptr, &predication->buffer) != VK_SUCCESS)
                return nullptr;
            VkMemoryRequirements requirements;
            VULKAN_HPP_DEFAULT_DISPATCHER.vkGetBufferMemoryRequirements(predication->device, predication->buffer, &requirements);
            VkPhysicalDeviceMemoryProperties memoryProperties;
            VULKAN_HPP_DEFAULT_DISPATCHER.vkGetPhysicalDeviceMemoryProperties(
                DeviceManagerVKAccess::PhysicalDevice(static_cast<DeviceManager_VK*>(a->deviceManager.get())), &memoryProperties);
            const VkMemoryPropertyFlags wanted = VK_MEMORY_PROPERTY_HOST_VISIBLE_BIT | VK_MEMORY_PROPERTY_HOST_COHERENT_BIT;
            uint32_t memoryType = UINT32_MAX;
            for (uint32_t i = 0; i < memoryProperties.memoryTypeCount && memoryType == UINT32_MAX; i++)
            {
                if ((requirements.memoryTypeBits & (1u << i)) && (memoryProperties.memoryTypes[i].propertyFlags & wanted) == wanted)
                    memoryType = i;
            }
            VkMemoryAllocateInfo allocateInfo = { VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO };
            allocateInfo.allocationSize = requirements.size;
            allocateInfo.memoryTypeIndex = memoryType;
            if (memoryType == UINT32_MAX
                || VULKAN_HPP_DEFAULT_DISPATCHER.vkAllocateMemory(predication->device, &allocateInfo, nullptr, &predication->memory) != VK_SUCCESS
                || VULKAN_HPP_DEFAULT_DISPATCHER.vkBindBufferMemory(predication->device, predication->buffer, predication->memory, 0) != VK_SUCCESS
                || VULKAN_HPP_DEFAULT_DISPATCHER.vkMapMemory(predication->device, predication->memory, 0, VK_WHOLE_SIZE, 0, &mapped) != VK_SUCCESS)
                return nullptr;
        }
#endif
        if (!mapped)
            return nullptr;
        predication->values = static_cast<uint64_t*>(mapped);
        for (uint32_t i = 0; i < predication->count; i++)
            predication->values[i] = 1;
        return a->OwnObject(predication);
    }

    // Value `index`: 0 skips the draws it decides, anything else lets them happen. Seen by the GPU
    // when it executes the draws (not when they are recorded).
    DONUT_API void Donut_SetPredicationValue(PredicationBuffer* predicationBuffer, int index, int value)
    {
        auto* predication = predicationBuffer;
        if (index >= 0 && uint32_t(index) < predication->count)
            predication->values[index] = value != 0 ? 1 : 0;
    }

    // Donut_DrawIndexedRangeWithPushConstants, drawn only if value `index` of a predication buffer
    // isn't 0 when the GPU gets to it.
    DONUT_API void Donut_DrawIndexedRangeWithPushConstantsPredicated(FrameContext* frame, int indexCount, int startIndex, int baseVertex,
        const void* data, int byteSize, PredicationBuffer* predicationBuffer, int index)
    {
        auto* predication = predicationBuffer;
        FrameContext* ctx = frame;
        if (ctx->draw.viewport.viewports.empty())
            ctx->draw.viewport.addViewportAndScissorRect(ctx->draw.framebuffer->getFramebufferInfo().getViewport());
        // On Vulkan this begins the render pass: the conditional block lies within it.
        ctx->commandList->setGraphicsState(ctx->draw);
        ctx->commandList->setPushConstants(data, static_cast<size_t>(byteSize));

        nvrhi::DrawArguments args;
        args.vertexCount = static_cast<uint32_t>(indexCount);
        args.startIndexLocation = static_cast<uint32_t>(startIndex);
        args.startVertexLocation = static_cast<uint32_t>(baseVertex);
        const uint64_t offset = sizeof(uint64_t) * static_cast<uint64_t>(index);
#if DONUT_WITH_DX12
        if (predication->api == nvrhi::GraphicsAPI::D3D12)
        {
            ID3D12GraphicsCommandList* d3dCommandList = ctx->commandList->getNativeObject(nvrhi::ObjectTypes::D3D12_GraphicsCommandList);
            // "Equal zero": the draw is skipped when the value is 0.
            d3dCommandList->SetPredication(predication->resource.Get(), offset, D3D12_PREDICATION_OP_EQUAL_ZERO);
            ctx->commandList->drawIndexed(args);
            d3dCommandList->SetPredication(nullptr, 0, D3D12_PREDICATION_OP_EQUAL_ZERO);
            return;
        }
#endif
#if DONUT_WITH_VULKAN
        if (predication->api == nvrhi::GraphicsAPI::VULKAN)
        {
            VkCommandBuffer commandBuffer = ctx->commandList->getNativeObject(nvrhi::ObjectTypes::VK_CommandBuffer);
            VkConditionalRenderingBeginInfoEXT beginInfo = { VK_STRUCTURE_TYPE_CONDITIONAL_RENDERING_BEGIN_INFO_EXT };
            beginInfo.buffer = predication->buffer;
            beginInfo.offset = offset;
            VULKAN_HPP_DEFAULT_DISPATCHER.vkCmdBeginConditionalRenderingEXT(commandBuffer, &beginInfo);
            ctx->commandList->drawIndexed(args);
            VULKAN_HPP_DEFAULT_DISPATCHER.vkCmdEndConditionalRenderingEXT(commandBuffer);
            return;
        }
#endif
        ctx->commandList->drawIndexed(args);
    }

    // Binary occlusion queries resolved on the GPU into values that predicate draws
    // (Donut_CreateOcclusionPredication): D3D12's occlusion query heap resolved into a predication
    // buffer, Vulkan's occlusion query pool copied into a conditional rendering buffer.
    struct OcclusionPredication
    {
        nvrhi::GraphicsAPI api = nvrhi::GraphicsAPI::D3D12;
        uint32_t count = 0;
#if DONUT_WITH_DX12
        Microsoft::WRL::ComPtr<ID3D12QueryHeap> queryHeap;
        Microsoft::WRL::ComPtr<ID3D12Resource> resource;
#endif
#if DONUT_WITH_VULKAN
        VkDevice device = VK_NULL_HANDLE;
        VkQueryPool queryPool = VK_NULL_HANDLE;
        VkBuffer buffer = VK_NULL_HANDLE;
        VkDeviceMemory memory = VK_NULL_HANDLE;
        // Its values are zeroed by the first command list that uses it.
        bool cleared = false;
#endif

        ~OcclusionPredication()
        {
#if DONUT_WITH_VULKAN
            if (queryPool != VK_NULL_HANDLE)
                VULKAN_HPP_DEFAULT_DISPATCHER.vkDestroyQueryPool(device, queryPool, nullptr);
            if (buffer != VK_NULL_HANDLE)
                VULKAN_HPP_DEFAULT_DISPATCHER.vkDestroyBuffer(device, buffer, nullptr);
            if (memory != VK_NULL_HANDLE)
                VULKAN_HPP_DEFAULT_DISPATCHER.vkFreeMemory(device, memory, nullptr);
#endif
        }
    };

    // count binary occlusion queries (Donut_DrawVerticesWithOcclusionQuery) and their resolved
    // results (Donut_ResolveOcclusionQueries), which predicate draws
    // (Donut_DrawVerticesOcclusionPredicated); every result starts as 0, occluded. Requires
    // Donut_HasConditionalRendering; null otherwise or on failure.
    DONUT_API OcclusionPredication* Donut_CreateOcclusionPredication(App* app, int count)
    {
        App* a = app;
        if (!a->conditionalRendering || count <= 0)
            return nullptr;
        nvrhi::IDevice* device = a->device();
        auto occlusion = std::make_shared<OcclusionPredication>();
        occlusion->api = device->getGraphicsAPI();
        occlusion->count = static_cast<uint32_t>(count);
        const uint64_t byteSize = sizeof(uint64_t) * occlusion->count;
#if DONUT_WITH_DX12
        if (occlusion->api == nvrhi::GraphicsAPI::D3D12)
        {
            ID3D12Device* d3dDevice = device->getNativeObject(nvrhi::ObjectTypes::D3D12_Device);
            D3D12_QUERY_HEAP_DESC heapDesc = {};
            heapDesc.Type = D3D12_QUERY_HEAP_TYPE_OCCLUSION;
            heapDesc.Count = occlusion->count;
            D3D12_HEAP_PROPERTIES heapProperties = {};
            heapProperties.Type = D3D12_HEAP_TYPE_DEFAULT;
            D3D12_RESOURCE_DESC bufferDesc = {};
            bufferDesc.Dimension = D3D12_RESOURCE_DIMENSION_BUFFER;
            bufferDesc.Width = byteSize;
            bufferDesc.Height = 1;
            bufferDesc.DepthOrArraySize = 1;
            bufferDesc.MipLevels = 1;
            bufferDesc.SampleDesc.Count = 1;
            bufferDesc.Layout = D3D12_TEXTURE_LAYOUT_ROW_MAJOR;
            // A committed resource's memory starts zeroed.
            if (FAILED(d3dDevice->CreateQueryHeap(&heapDesc, IID_PPV_ARGS(&occlusion->queryHeap)))
                || FAILED(d3dDevice->CreateCommittedResource(&heapProperties, D3D12_HEAP_FLAG_NONE, &bufferDesc,
                    D3D12_RESOURCE_STATE_PREDICATION, nullptr, IID_PPV_ARGS(&occlusion->resource))))
                return nullptr;
        }
#endif
#if DONUT_WITH_VULKAN
        if (occlusion->api == nvrhi::GraphicsAPI::VULKAN)
        {
            occlusion->device = device->getNativeObject(nvrhi::ObjectTypes::VK_Device);
            VkQueryPoolCreateInfo poolInfo = { VK_STRUCTURE_TYPE_QUERY_POOL_CREATE_INFO };
            poolInfo.queryType = VK_QUERY_TYPE_OCCLUSION;
            poolInfo.queryCount = occlusion->count;
            if (VULKAN_HPP_DEFAULT_DISPATCHER.vkCreateQueryPool(occlusion->device, &poolInfo, nullptr, &occlusion->queryPool) != VK_SUCCESS)
                return nullptr;
            VkBufferCreateInfo bufferInfo = { VK_STRUCTURE_TYPE_BUFFER_CREATE_INFO };
            bufferInfo.size = byteSize;
            bufferInfo.usage = VK_BUFFER_USAGE_CONDITIONAL_RENDERING_BIT_EXT | VK_BUFFER_USAGE_TRANSFER_DST_BIT;
            bufferInfo.sharingMode = VK_SHARING_MODE_EXCLUSIVE;
            if (VULKAN_HPP_DEFAULT_DISPATCHER.vkCreateBuffer(occlusion->device, &bufferInfo, nullptr, &occlusion->buffer) != VK_SUCCESS)
                return nullptr;
            VkMemoryRequirements requirements;
            VULKAN_HPP_DEFAULT_DISPATCHER.vkGetBufferMemoryRequirements(occlusion->device, occlusion->buffer, &requirements);
            VkPhysicalDeviceMemoryProperties memoryProperties;
            VULKAN_HPP_DEFAULT_DISPATCHER.vkGetPhysicalDeviceMemoryProperties(
                DeviceManagerVKAccess::PhysicalDevice(static_cast<DeviceManager_VK*>(a->deviceManager.get())), &memoryProperties);
            uint32_t memoryType = UINT32_MAX;
            for (uint32_t i = 0; i < memoryProperties.memoryTypeCount && memoryType == UINT32_MAX; i++)
            {
                if ((requirements.memoryTypeBits & (1u << i))
                    && (memoryProperties.memoryTypes[i].propertyFlags & VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT))
                    memoryType = i;
            }
            VkMemoryAllocateInfo allocateInfo = { VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO };
            allocateInfo.allocationSize = requirements.size;
            allocateInfo.memoryTypeIndex = memoryType;
            if (memoryType == UINT32_MAX
                || VULKAN_HPP_DEFAULT_DISPATCHER.vkAllocateMemory(occlusion->device, &allocateInfo, nullptr, &occlusion->memory) != VK_SUCCESS
                || VULKAN_HPP_DEFAULT_DISPATCHER.vkBindBufferMemory(occlusion->device, occlusion->buffer, occlusion->memory, 0) != VK_SUCCESS)
                return nullptr;
        }
#endif
        return a->OwnObject(occlusion);
    }

#if DONUT_WITH_VULKAN
    // Ends NVRHI's render pass (its next draw begins another, loading the targets) for commands
    // Vulkan takes outside render passes only, and zeroes the results the first time.
    static VkCommandBuffer BeginOcclusionCommands(FrameContext* ctx, OcclusionPredication* occlusion)
    {
        ctx->commandList->clearState();
        VkCommandBuffer commandBuffer = ctx->commandList->getNativeObject(nvrhi::ObjectTypes::VK_CommandBuffer);
        if (!occlusion->cleared)
        {
            VULKAN_HPP_DEFAULT_DISPATCHER.vkCmdFillBuffer(commandBuffer, occlusion->buffer, 0, VK_WHOLE_SIZE, 0);
            VkMemoryBarrier barrier = { VK_STRUCTURE_TYPE_MEMORY_BARRIER };
            barrier.srcAccessMask = VK_ACCESS_TRANSFER_WRITE_BIT;
            barrier.dstAccessMask = VK_ACCESS_CONDITIONAL_RENDERING_READ_BIT_EXT | VK_ACCESS_TRANSFER_WRITE_BIT;
            VULKAN_HPP_DEFAULT_DISPATCHER.vkCmdPipelineBarrier(commandBuffer, VK_PIPELINE_STAGE_TRANSFER_BIT,
                VK_PIPELINE_STAGE_CONDITIONAL_RENDERING_BIT_EXT | VK_PIPELINE_STAGE_TRANSFER_BIT, 0, 1, &barrier, 0, nullptr, 0, nullptr);
            occlusion->cleared = true;
        }
        return commandBuffer;
    }
#endif

    // Draws vertexCount vertices (Donut_DrawVertices) inside binary occlusion query `index`: its
    // result says whether any of their samples passed the depth and stencil tests.
    DONUT_API void Donut_DrawVerticesWithOcclusionQuery(FrameContext* frame, int vertexCount, OcclusionPredication* occlusionPredication, int index)
    {
        auto* occlusion = occlusionPredication;
        FrameContext* ctx = frame;
        if (index < 0 || uint32_t(index) >= occlusion->count)
            return;
        if (ctx->draw.viewport.viewports.empty())
            ctx->draw.viewport.addViewportAndScissorRect(ctx->draw.framebuffer->getFramebufferInfo().getViewport());
        nvrhi::DrawArguments args;
        args.vertexCount = static_cast<uint32_t>(vertexCount);
#if DONUT_WITH_DX12
        if (occlusion->api == nvrhi::GraphicsAPI::D3D12)
        {
            ctx->commandList->setGraphicsState(ctx->draw);
            ID3D12GraphicsCommandList* d3dCommandList = ctx->commandList->getNativeObject(nvrhi::ObjectTypes::D3D12_GraphicsCommandList);
            d3dCommandList->BeginQuery(occlusion->queryHeap.Get(), D3D12_QUERY_TYPE_BINARY_OCCLUSION, UINT(index));
            ctx->commandList->draw(args);
            d3dCommandList->EndQuery(occlusion->queryHeap.Get(), D3D12_QUERY_TYPE_BINARY_OCCLUSION, UINT(index));
            return;
        }
#endif
#if DONUT_WITH_VULKAN
        if (occlusion->api == nvrhi::GraphicsAPI::VULKAN)
        {
            // Reset outside the render pass, then the query within the one the draw begins.
            VkCommandBuffer commandBuffer = BeginOcclusionCommands(ctx, occlusion);
            VULKAN_HPP_DEFAULT_DISPATCHER.vkCmdResetQueryPool(commandBuffer, occlusion->queryPool, uint32_t(index), 1);
            ctx->commandList->setGraphicsState(ctx->draw);
            VULKAN_HPP_DEFAULT_DISPATCHER.vkCmdBeginQuery(commandBuffer, occlusion->queryPool, uint32_t(index), 0);
            ctx->commandList->draw(args);
            VULKAN_HPP_DEFAULT_DISPATCHER.vkCmdEndQuery(commandBuffer, occlusion->queryPool, uint32_t(index));
            return;
        }
#endif
    }

    // Resolves the queries into the predication values for the draws after it: 1 where samples
    // passed, 0 where none did (the GPU waits for the queries).
    DONUT_API void Donut_ResolveOcclusionQueries(FrameContext* frame, OcclusionPredication* occlusionPredication)
    {
        auto* occlusion = occlusionPredication;
        FrameContext* ctx = frame;
#if DONUT_WITH_DX12
        if (occlusion->api == nvrhi::GraphicsAPI::D3D12)
        {
            ID3D12GraphicsCommandList* d3dCommandList = ctx->commandList->getNativeObject(nvrhi::ObjectTypes::D3D12_GraphicsCommandList);
            D3D12_RESOURCE_BARRIER barrier = {};
            barrier.Type = D3D12_RESOURCE_BARRIER_TYPE_TRANSITION;
            barrier.Transition.pResource = occlusion->resource.Get();
            barrier.Transition.Subresource = D3D12_RESOURCE_BARRIER_ALL_SUBRESOURCES;
            barrier.Transition.StateBefore = D3D12_RESOURCE_STATE_PREDICATION;
            barrier.Transition.StateAfter = D3D12_RESOURCE_STATE_COPY_DEST;
            d3dCommandList->ResourceBarrier(1, &barrier);
            d3dCommandList->ResolveQueryData(occlusion->queryHeap.Get(), D3D12_QUERY_TYPE_BINARY_OCCLUSION, 0,
                occlusion->count, occlusion->resource.Get(), 0);
            std::swap(barrier.Transition.StateBefore, barrier.Transition.StateAfter);
            d3dCommandList->ResourceBarrier(1, &barrier);
            return;
        }
#endif
#if DONUT_WITH_VULKAN
        if (occlusion->api == nvrhi::GraphicsAPI::VULKAN)
        {
            VkCommandBuffer commandBuffer = BeginOcclusionCommands(ctx, occlusion);
            // After the predicated draws that read the old values.
            VkMemoryBarrier before = { VK_STRUCTURE_TYPE_MEMORY_BARRIER };
            before.srcAccessMask = VK_ACCESS_CONDITIONAL_RENDERING_READ_BIT_EXT;
            before.dstAccessMask = VK_ACCESS_TRANSFER_WRITE_BIT;
            VULKAN_HPP_DEFAULT_DISPATCHER.vkCmdPipelineBarrier(commandBuffer, VK_PIPELINE_STAGE_CONDITIONAL_RENDERING_BIT_EXT,
                VK_PIPELINE_STAGE_TRANSFER_BIT, 0, 1, &before, 0, nullptr, 0, nullptr);
            // 32-bit results 8 bytes apart, as D3D12's; conditional rendering reads 32 bits.
            VULKAN_HPP_DEFAULT_DISPATCHER.vkCmdCopyQueryPoolResults(commandBuffer, occlusion->queryPool, 0, occlusion->count,
                occlusion->buffer, 0, sizeof(uint64_t), VK_QUERY_RESULT_WAIT_BIT);
            VkMemoryBarrier after = { VK_STRUCTURE_TYPE_MEMORY_BARRIER };
            after.srcAccessMask = VK_ACCESS_TRANSFER_WRITE_BIT;
            after.dstAccessMask = VK_ACCESS_CONDITIONAL_RENDERING_READ_BIT_EXT;
            VULKAN_HPP_DEFAULT_DISPATCHER.vkCmdPipelineBarrier(commandBuffer, VK_PIPELINE_STAGE_TRANSFER_BIT,
                VK_PIPELINE_STAGE_CONDITIONAL_RENDERING_BIT_EXT, 0, 1, &after, 0, nullptr, 0, nullptr);
            return;
        }
#endif
    }

    // Draws vertexCount vertices (Donut_DrawVertices) only if resolved result `index` isn't 0 when
    // the GPU gets to it.
    DONUT_API void Donut_DrawVerticesOcclusionPredicated(FrameContext* frame, int vertexCount, OcclusionPredication* occlusionPredication, int index)
    {
        auto* occlusion = occlusionPredication;
        FrameContext* ctx = frame;
        if (index < 0 || uint32_t(index) >= occlusion->count)
            return;
        if (ctx->draw.viewport.viewports.empty())
            ctx->draw.viewport.addViewportAndScissorRect(ctx->draw.framebuffer->getFramebufferInfo().getViewport());
#if DONUT_WITH_VULKAN
        // Zeroed outside the render pass the draw begins.
        if (occlusion->api == nvrhi::GraphicsAPI::VULKAN && !occlusion->cleared)
            BeginOcclusionCommands(ctx, occlusion);
#endif
        ctx->commandList->setGraphicsState(ctx->draw);
        nvrhi::DrawArguments args;
        args.vertexCount = static_cast<uint32_t>(vertexCount);
        const uint64_t offset = sizeof(uint64_t) * static_cast<uint64_t>(index);
#if DONUT_WITH_DX12
        if (occlusion->api == nvrhi::GraphicsAPI::D3D12)
        {
            ID3D12GraphicsCommandList* d3dCommandList = ctx->commandList->getNativeObject(nvrhi::ObjectTypes::D3D12_GraphicsCommandList);
            d3dCommandList->SetPredication(occlusion->resource.Get(), offset, D3D12_PREDICATION_OP_EQUAL_ZERO);
            ctx->commandList->draw(args);
            d3dCommandList->SetPredication(nullptr, 0, D3D12_PREDICATION_OP_EQUAL_ZERO);
            return;
        }
#endif
#if DONUT_WITH_VULKAN
        if (occlusion->api == nvrhi::GraphicsAPI::VULKAN)
        {
            VkCommandBuffer commandBuffer = ctx->commandList->getNativeObject(nvrhi::ObjectTypes::VK_CommandBuffer);
            VkConditionalRenderingBeginInfoEXT beginInfo = { VK_STRUCTURE_TYPE_CONDITIONAL_RENDERING_BEGIN_INFO_EXT };
            beginInfo.buffer = occlusion->buffer;
            beginInfo.offset = offset;
            VULKAN_HPP_DEFAULT_DISPATCHER.vkCmdBeginConditionalRenderingEXT(commandBuffer, &beginInfo);
            ctx->commandList->draw(args);
            VULKAN_HPP_DEFAULT_DISPATCHER.vkCmdEndConditionalRenderingEXT(commandBuffer);
            return;
        }
#endif
    }

    // The buffer indirect draws read their arguments from (Donut_CreateDrawIndexedIndirectBuffer).
    DONUT_API void Donut_DrawSetIndirectBuffer(FrameContext* frame, nvrhi::IBuffer* indirectBuffer)
    {
        frame->draw.indirectParams = indirectBuffer;
    }

    // drawCount indexed draws, their arguments read from the indirect buffer from offsetBytes on
    // (20 bytes each). The draw described stays, so this can repeat with other offsets.
    DONUT_API void Donut_DrawIndexedIndirect(FrameContext* frame, int offsetBytes, int drawCount)
    {
        FrameContext* ctx = frame;
        if (ctx->draw.viewport.viewports.empty())
            ctx->draw.viewport.addViewportAndScissorRect(ctx->draw.framebuffer->getFramebufferInfo().getViewport());
        // NVRHI skips the parts of the state that haven't changed since the previous draw.
        ctx->commandList->setGraphicsState(ctx->draw);
        ctx->commandList->drawIndexedIndirect(static_cast<uint32_t>(offsetBytes), static_cast<uint32_t>(drawCount));
    }

    // Same, with byteSize bytes of push constants from data (the binding set's Donut_BindPushConstants
    // item): e.g. where in a buffer the instances of these draws start, which a D3D12 shader can't see
    // as the arguments' first instance.
    DONUT_API void Donut_DrawIndexedIndirectWithPushConstants(FrameContext* frame, int offsetBytes, int drawCount, const void* data, int byteSize)
    {
        FrameContext* ctx = frame;
        if (ctx->draw.viewport.viewports.empty())
            ctx->draw.viewport.addViewportAndScissorRect(ctx->draw.framebuffer->getFramebufferInfo().getViewport());
        ctx->commandList->setGraphicsState(ctx->draw);
        ctx->commandList->setPushConstants(data, static_cast<size_t>(byteSize));
        ctx->commandList->drawIndexedIndirect(static_cast<uint32_t>(offsetBytes), static_cast<uint32_t>(drawCount));
    }

    // Up to maxDrawCount indexed draws, their arguments read from the indirect buffer from
    // offsetBytes on and their count from countBuffer at countOffsetBytes (a uint). Needs
    // IndirectDraw_Count (D3D12; Vulkan's drawIndirectCount).
    DONUT_API void Donut_DrawIndexedIndirectCount(FrameContext* frame, nvrhi::IBuffer* countBuffer, int offsetBytes, int countOffsetBytes, int maxDrawCount)
    {
        FrameContext* ctx = frame;
        if (ctx->draw.viewport.viewports.empty())
            ctx->draw.viewport.addViewportAndScissorRect(ctx->draw.framebuffer->getFramebufferInfo().getViewport());
        ctx->draw.indirectCountBuffer = countBuffer;
        ctx->commandList->setGraphicsState(ctx->draw);
        ctx->commandList->drawIndexedIndirectCount(static_cast<uint32_t>(offsetBytes), static_cast<uint32_t>(countOffsetBytes),
            static_cast<uint32_t>(maxDrawCount));
        ctx->draw.indirectCountBuffer = nullptr;
    }

    // Copies a texture of the back buffer's size and a compatible format (e.g. RGBA8_UNORM) into
    // the back buffer, without conversion.
    DONUT_API void Donut_CopyTextureToFrame(FrameContext* frame, nvrhi::ITexture* texture)
    {
        FrameContext* ctx = frame;
        ctx->commandList->copyTexture(ctx->framebuffer->getDesc().colorAttachments[0].texture, nvrhi::TextureSlice(),
            texture, nvrhi::TextureSlice());
    }

    // Same as Donut_DrawIndexed, without an index buffer: vertexCount vertices.
    DONUT_API void Donut_DrawVertices(FrameContext* frame, int vertexCount)
    {
        FrameContext* ctx = frame;
        if (ctx->draw.viewport.viewports.empty())
            ctx->draw.viewport.addViewportAndScissorRect(ctx->draw.framebuffer->getFramebufferInfo().getViewport());
        ctx->commandList->setGraphicsState(ctx->draw);

        nvrhi::DrawArguments args;
        args.vertexCount = static_cast<uint32_t>(vertexCount);
        ctx->commandList->draw(args);
    }

    // Same, with byteSize bytes of push constants from data; the draw described stays.
    DONUT_API void Donut_DrawVerticesWithPushConstants(FrameContext* frame, int vertexCount, const void* data, int byteSize)
    {
        FrameContext* ctx = frame;
        if (ctx->draw.viewport.viewports.empty())
            ctx->draw.viewport.addViewportAndScissorRect(ctx->draw.framebuffer->getFramebufferInfo().getViewport());
        ctx->commandList->setGraphicsState(ctx->draw);
        ctx->commandList->setPushConstants(data, static_cast<size_t>(byteSize));

        nvrhi::DrawArguments args;
        args.vertexCount = static_cast<uint32_t>(vertexCount);
        ctx->commandList->draw(args);
    }

    // Same, from vertex startVertex on.
    DONUT_API void Donut_DrawVerticesRangeWithPushConstants(FrameContext* frame, int vertexCount, int startVertex, const void* data, int byteSize)
    {
        FrameContext* ctx = frame;
        if (ctx->draw.viewport.viewports.empty())
            ctx->draw.viewport.addViewportAndScissorRect(ctx->draw.framebuffer->getFramebufferInfo().getViewport());
        ctx->commandList->setGraphicsState(ctx->draw);
        ctx->commandList->setPushConstants(data, static_cast<size_t>(byteSize));

        nvrhi::DrawArguments args;
        args.vertexCount = static_cast<uint32_t>(vertexCount);
        args.startVertexLocation = static_cast<uint32_t>(startVertex);
        ctx->commandList->draw(args);
    }

    // Executes what the frame's command list holds so far, and reopens it for the rest of the frame:
    // e.g. so that copies out of a tiled texture run before Donut_ApplyTileMappings remaps it.
    DONUT_API void Donut_SubmitFrameCommandList(App* app, FrameContext* frame)
    {
        FrameContext* ctx = frame;
        ctx->commandList->close();
        app->device()->executeCommandList(ctx->commandList);
        ctx->commandList->open();
    }

    // Starts describing a mesh shader draw with a meshlet pipeline, over the whole framebuffer; add
    // binding sets and a viewport with the Donut_Draw* functions, then issue it with
    // Donut_DrawMeshTasks.
    DONUT_API void Donut_BeginMeshDraw(FrameContext* frame, nvrhi::IMeshletPipeline* meshletPipeline)
    {
        FrameContext* ctx = frame;
        ctx->draw = nvrhi::GraphicsState();
        ctx->draw.framebuffer = ctx->framebuffer;
        ctx->meshletPipeline = meshletPipeline;
    }

    // Same, into another framebuffer (the pipeline must be for its layout).
    DONUT_API void Donut_BeginMeshDrawToFramebuffer(FrameContext* frame, nvrhi::IMeshletPipeline* meshletPipeline, nvrhi::IFramebuffer* framebuffer)
    {
        FrameContext* ctx = frame;
        ctx->draw = nvrhi::GraphicsState();
        ctx->draw.framebuffer = framebuffer;
        ctx->meshletPipeline = meshletPipeline;
    }

    // Launches groupsX x 1 x 1 groups of the draw's first shader (amplification, or mesh without one).
    DONUT_API void Donut_DrawMeshTasks(FrameContext* frame, int groupsX)
    {
        FrameContext* ctx = frame;
        if (ctx->draw.viewport.viewports.empty())
            ctx->draw.viewport.addViewportAndScissorRect(ctx->draw.framebuffer->getFramebufferInfo().getViewport());

        nvrhi::MeshletState state;
        state.pipeline = ctx->meshletPipeline;
        state.framebuffer = ctx->draw.framebuffer;
        state.viewport = ctx->draw.viewport;
        state.bindings = ctx->draw.bindings;
        ctx->commandList->setMeshletState(state);
        ctx->commandList->dispatchMesh(static_cast<uint32_t>(groupsX));
    }

    // Same, with byteSize bytes of push constants from data (the binding set's Donut_BindPushConstants
    // slot), e.g. what the draw's mesh shader reads of the mesh.
    DONUT_API void Donut_DrawMeshTasksWithPushConstants(FrameContext* frame, int groupsX, const void* data, int byteSize)
    {
        FrameContext* ctx = frame;
        if (ctx->draw.viewport.viewports.empty())
            ctx->draw.viewport.addViewportAndScissorRect(ctx->draw.framebuffer->getFramebufferInfo().getViewport());

        nvrhi::MeshletState state;
        state.pipeline = ctx->meshletPipeline;
        state.framebuffer = ctx->draw.framebuffer;
        state.viewport = ctx->draw.viewport;
        state.bindings = ctx->draw.bindings;
        ctx->commandList->setMeshletState(state);
        ctx->commandList->setPushConstants(data, static_cast<size_t>(byteSize));
        ctx->commandList->dispatchMesh(static_cast<uint32_t>(groupsX));
    }

    // Same as Donut_DrawMeshTasks, launching groupsX x groupsY groups.
    DONUT_API void Donut_DrawMeshTasks2D(FrameContext* frame, int groupsX, int groupsY)
    {
        FrameContext* ctx = frame;
        if (ctx->draw.viewport.viewports.empty())
            ctx->draw.viewport.addViewportAndScissorRect(ctx->draw.framebuffer->getFramebufferInfo().getViewport());

        nvrhi::MeshletState state;
        state.pipeline = ctx->meshletPipeline;
        state.framebuffer = ctx->draw.framebuffer;
        state.viewport = ctx->draw.viewport;
        state.bindings = ctx->draw.bindings;
        ctx->commandList->setMeshletState(state);
        ctx->commandList->dispatchMesh(static_cast<uint32_t>(groupsX), static_cast<uint32_t>(groupsY));
    }

    // Pipeline statistics of mesh shader draws: the pixel, amplification (task) and mesh shader
    // invocations. NVRHI has no such queries: native D3D12 query heaps and Vulkan query pools, a ring
    // of them, each read back when it comes round again (a few frames later, without waiting).
    struct MeshPipelineStatistics
    {
        static constexpr uint32_t Slots = 4;
        nvrhi::GraphicsAPI api = nvrhi::GraphicsAPI::D3D12;
        uint32_t slot = 0;
        bool slotUsed[Slots] = {};
        // Pixel, amplification and mesh shader invocations, the latest read back.
        uint64_t values[3] = {};
#if DONUT_WITH_DX12
        Microsoft::WRL::ComPtr<ID3D12QueryHeap> queryHeap;
        Microsoft::WRL::ComPtr<ID3D12Resource> readback;
#endif
#if DONUT_WITH_VULKAN
        VkDevice device = VK_NULL_HANDLE;
        VkQueryPool queryPool = VK_NULL_HANDLE;
#endif

        ~MeshPipelineStatistics()
        {
#if DONUT_WITH_VULKAN
            if (queryPool != VK_NULL_HANDLE)
                VULKAN_HPP_DEFAULT_DISPATCHER.vkDestroyQueryPool(device, queryPool, nullptr);
#endif
        }
    };

    // Null when the device can't count mesh shader work: D3D11, D3D12 without
    // MeshShaderPipelineStatsSupported, Vulkan without pipelineStatisticsQuery and meshShaderQueries
    // (or without mesh shaders).
    DONUT_API MeshPipelineStatistics* Donut_CreateMeshPipelineStatistics(App* app)
    {
        App* a = app;
        nvrhi::IDevice* device = a->device();
        if (!device->queryFeatureSupport(nvrhi::Feature::Meshlets))
            return nullptr;

        auto stats = std::make_shared<MeshPipelineStatistics>();
        stats->api = device->getGraphicsAPI();
#if DONUT_WITH_DX12
        if (stats->api == nvrhi::GraphicsAPI::D3D12)
        {
            ID3D12Device* d3dDevice = device->getNativeObject(nvrhi::ObjectTypes::D3D12_Device);
            D3D12_FEATURE_DATA_D3D12_OPTIONS9 options = {};
            if (FAILED(d3dDevice->CheckFeatureSupport(D3D12_FEATURE_D3D12_OPTIONS9, &options, sizeof(options)))
                || !options.MeshShaderPipelineStatsSupported)
                return nullptr;

            D3D12_QUERY_HEAP_DESC heapDesc = {};
            heapDesc.Type = D3D12_QUERY_HEAP_TYPE_PIPELINE_STATISTICS1;
            heapDesc.Count = MeshPipelineStatistics::Slots;
            if (FAILED(d3dDevice->CreateQueryHeap(&heapDesc, IID_PPV_ARGS(&stats->queryHeap))))
                return nullptr;

            D3D12_HEAP_PROPERTIES heapProperties = {};
            heapProperties.Type = D3D12_HEAP_TYPE_READBACK;
            D3D12_RESOURCE_DESC bufferDesc = {};
            bufferDesc.Dimension = D3D12_RESOURCE_DIMENSION_BUFFER;
            bufferDesc.Width = sizeof(D3D12_QUERY_DATA_PIPELINE_STATISTICS1) * MeshPipelineStatistics::Slots;
            bufferDesc.Height = 1;
            bufferDesc.DepthOrArraySize = 1;
            bufferDesc.MipLevels = 1;
            bufferDesc.SampleDesc.Count = 1;
            bufferDesc.Layout = D3D12_TEXTURE_LAYOUT_ROW_MAJOR;
            if (FAILED(d3dDevice->CreateCommittedResource(&heapProperties, D3D12_HEAP_FLAG_NONE, &bufferDesc,
                    D3D12_RESOURCE_STATE_COPY_DEST, nullptr, IID_PPV_ARGS(&stats->readback))))
                return nullptr;
            return a->OwnObject(stats);
        }
#endif
#if DONUT_WITH_VULKAN
        if (stats->api == nvrhi::GraphicsAPI::VULKAN)
        {
            if (!a->pipelineStatisticsQuery)
                return nullptr;
            const vk::PhysicalDevice physicalDevice = DeviceManagerVKAccess::PhysicalDevice(
                static_cast<DeviceManager_VK*>(a->deviceManager.get()));
            // Donut enables the mesh shader features the GPU has.
            auto meshShaderFeatures = vk::PhysicalDeviceMeshShaderFeaturesEXT();
            auto features2 = vk::PhysicalDeviceFeatures2().setPNext(&meshShaderFeatures);
            physicalDevice.getFeatures2(&features2);
            if (!meshShaderFeatures.meshShaderQueries)
                return nullptr;

            stats->device = device->getNativeObject(nvrhi::ObjectTypes::VK_Device);
            VkQueryPoolCreateInfo poolInfo = { VK_STRUCTURE_TYPE_QUERY_POOL_CREATE_INFO };
            poolInfo.queryType = VK_QUERY_TYPE_PIPELINE_STATISTICS;
            poolInfo.queryCount = MeshPipelineStatistics::Slots;
            // Results in bit order: pixel, task, mesh shader invocations.
            poolInfo.pipelineStatistics = VK_QUERY_PIPELINE_STATISTIC_FRAGMENT_SHADER_INVOCATIONS_BIT
                | VK_QUERY_PIPELINE_STATISTIC_TASK_SHADER_INVOCATIONS_BIT_EXT
                | VK_QUERY_PIPELINE_STATISTIC_MESH_SHADER_INVOCATIONS_BIT_EXT;
            if (VULKAN_HPP_DEFAULT_DISPATCHER.vkCreateQueryPool(stats->device, &poolInfo, nullptr, &stats->queryPool) != VK_SUCCESS)
                return nullptr;
            return a->OwnObject(stats);
        }
#endif
        return nullptr;
    }

    // Starts the frame's statistics, before the frame's first draw (Vulkan resets queries outside
    // render passes): reads back the results of the query this frame reuses, if it was used.
    DONUT_API void Donut_BeginMeshPipelineStatisticsFrame(FrameContext* frame, MeshPipelineStatistics* meshPipelineStatistics)
    {
        auto* stats = meshPipelineStatistics;
        nvrhi::ICommandList* commandList = frame->commandList;
        stats->slot = (stats->slot + 1) % MeshPipelineStatistics::Slots;
        const uint32_t slot = stats->slot;
#if DONUT_WITH_DX12
        if (stats->api == nvrhi::GraphicsAPI::D3D12 && stats->slotUsed[slot])
        {
            const SIZE_T offset = sizeof(D3D12_QUERY_DATA_PIPELINE_STATISTICS1) * slot;
            const D3D12_RANGE range = { offset, offset + sizeof(D3D12_QUERY_DATA_PIPELINE_STATISTICS1) };
            void* mapped = nullptr;
            if (SUCCEEDED(stats->readback->Map(0, &range, &mapped)))
            {
                D3D12_QUERY_DATA_PIPELINE_STATISTICS1 data;
                memcpy(&data, static_cast<uint8_t*>(mapped) + offset, sizeof(data));
                const D3D12_RANGE written = { 0, 0 };
                stats->readback->Unmap(0, &written);
                stats->values[0] = data.PSInvocations;
                stats->values[1] = data.ASInvocations;
                stats->values[2] = data.MSInvocations;
            }
        }
#endif
#if DONUT_WITH_VULKAN
        if (stats->api == nvrhi::GraphicsAPI::VULKAN)
        {
            if (stats->slotUsed[slot])
            {
                uint64_t values[3];
                if (VULKAN_HPP_DEFAULT_DISPATCHER.vkGetQueryPoolResults(stats->device, stats->queryPool, slot, 1,
                        sizeof(values), values, sizeof(uint64_t), VK_QUERY_RESULT_64_BIT) == VK_SUCCESS)
                    memcpy(stats->values, values, sizeof(values));
            }
            VkCommandBuffer commandBuffer = commandList->getNativeObject(nvrhi::ObjectTypes::VK_CommandBuffer);
            VULKAN_HPP_DEFAULT_DISPATCHER.vkCmdResetQueryPool(commandBuffer, stats->queryPool, slot, 1);
        }
#endif
        stats->slotUsed[slot] = false;
    }

    // Same as Donut_DrawMeshTasks2D, counted by the frame's statistics.
    DONUT_API void Donut_DrawMeshTasksWithStatistics(FrameContext* frame, int groupsX, int groupsY, MeshPipelineStatistics* meshPipelineStatistics)
    {
        auto* stats = meshPipelineStatistics;
        FrameContext* ctx = frame;
        if (ctx->draw.viewport.viewports.empty())
            ctx->draw.viewport.addViewportAndScissorRect(ctx->draw.framebuffer->getFramebufferInfo().getViewport());

        nvrhi::MeshletState state;
        state.pipeline = ctx->meshletPipeline;
        state.framebuffer = ctx->draw.framebuffer;
        state.viewport = ctx->draw.viewport;
        state.bindings = ctx->draw.bindings;
        // On Vulkan this begins the render pass: the query lies within it.
        ctx->commandList->setMeshletState(state);

        const uint32_t slot = stats->slot;
#if DONUT_WITH_DX12
        if (stats->api == nvrhi::GraphicsAPI::D3D12)
        {
            ID3D12GraphicsCommandList* d3dCommandList = ctx->commandList->getNativeObject(nvrhi::ObjectTypes::D3D12_GraphicsCommandList);
            d3dCommandList->BeginQuery(stats->queryHeap.Get(), D3D12_QUERY_TYPE_PIPELINE_STATISTICS1, slot);
            ctx->commandList->dispatchMesh(static_cast<uint32_t>(groupsX), static_cast<uint32_t>(groupsY));
            d3dCommandList->EndQuery(stats->queryHeap.Get(), D3D12_QUERY_TYPE_PIPELINE_STATISTICS1, slot);
            d3dCommandList->ResolveQueryData(stats->queryHeap.Get(), D3D12_QUERY_TYPE_PIPELINE_STATISTICS1, slot, 1,
                stats->readback.Get(), sizeof(D3D12_QUERY_DATA_PIPELINE_STATISTICS1) * slot);
        }
#endif
#if DONUT_WITH_VULKAN
        if (stats->api == nvrhi::GraphicsAPI::VULKAN)
        {
            VkCommandBuffer commandBuffer = ctx->commandList->getNativeObject(nvrhi::ObjectTypes::VK_CommandBuffer);
            VULKAN_HPP_DEFAULT_DISPATCHER.vkCmdBeginQuery(commandBuffer, stats->queryPool, slot, 0);
            ctx->commandList->dispatchMesh(static_cast<uint32_t>(groupsX), static_cast<uint32_t>(groupsY));
            VULKAN_HPP_DEFAULT_DISPATCHER.vkCmdEndQuery(commandBuffer, stats->queryPool, slot);
        }
#endif
        stats->slotUsed[slot] = true;
    }

    // The latest results read back: which 0 for pixel shader invocations, 1 for amplification
    // (task) shader invocations, 2 for mesh shader invocations.
    DONUT_API double Donut_GetMeshPipelineStatistic(MeshPipelineStatistics* meshPipelineStatistics, int which)
    {
        auto* stats = meshPipelineStatistics;
        return which >= 0 && which < 3 ? double(stats->values[which]) : 0.0;
    }

    DONUT_API int Donut_GetFrameWidth(FrameContext* frame)
    {
        return static_cast<int>(frame->framebuffer->getFramebufferInfo().width);
    }

    DONUT_API int Donut_GetFrameHeight(FrameContext* frame)
    {
        return static_cast<int>(frame->framebuffer->getFramebufferInfo().height);
    }
}
