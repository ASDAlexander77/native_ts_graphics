// A scripted OpenXR runtime for tests (openxr_stub.json beside it; XR_RUNTIME_JSON names it): what
// nri_openxr.cpp calls, played out headless, with no headset and no window, so that the session's
// lifecycle, the swapchain and the frame loop run in ctest. Not a renderer: it creates the swapchain's
// images (real Vulkan images, two layers, on the session's device, handed over in
// COLOR_ATTACHMENT_OPTIMAL) and checks what the app does with the frames, nothing more.
//
// The Khronos loader loads it as any runtime (xrNegotiateLoaderRuntimeInterface). The script is the
// environment variable NTG_XR_STUB, key=value pairs separated by ';':
//   ready_ms=<ms>        the session becomes READY that long after it's created (300)
//   unfocus_frame=<n>    after n frames ended, FOCUSED -> VISIBLE (the system menu, the headset off)
//   refocus_frame=<n>    after n frames ended, VISIBLE -> FOCUSED again
//   recentre_frame=<n>   after n frames ended, LOCAL is recentred: REFERENCE_SPACE_CHANGE_PENDING, and the
//                        head's pose in LOCAL jumps (moved 0.4 m right, 0.3 m forward, turned 40 degrees left)
//   focus_frame=<n>      the session is FOCUSED only after n frames ended (else at once)
//   move_frame=<n>       after n frames ended, the player has walked as far, and turned: no event
//   exit_frame=<n>       after n frames ended, the runtime asks the app to exit: VISIBLE, SYNCHRONIZED,
//                        STOPPING; then, after xrEndSession, IDLE and EXITING
//   press=<n>[,<n>...]   the right hand's button is down for the 5 frames after n frames ended
//   turn=<n>[,-<n>...]   the right hand's stick is full right (-n: full left) for the 30 frames after n frames ended
//   steer=<n>[,-<n>...]  the left hand's stick is full right (-n: full left), for as long
//   pace=<n>[,-<n>...]   the left hand's stick is full forward (-n: full back), for as long
//   max_size=<n>         an eye's largest image is n x n (1024)
//   gpu=<n>              the headset is on the n-th real GPU, the best first (0)
//   gpu_early_fail=1     the first xrGetVulkanGraphicsDeviceKHR fails
//   no_input=1           xrCreateActionSet fails (a runtime without controller input)
// The head starts off LOCAL's origin, turned (0.1, 0.05, -0.08 m, 25 degrees left), as a real head is.
// The eyes are 0.063 m apart with Quest-like asymmetric angles.
//
// Each misuse (a frame begun outside a running session, a frame begun twice or ended unbegun, an image
// released unwaited, a projection view not matching the views located, xrEndSession not in STOPPING, bindings
// suggested or action sets attached after the attaching, an action read unsynced) is
// printed at once as "OpenXR stub: misuse: ..."; at xrDestroyInstance it prints
// "OpenXR stub: frames <ended> (layers <with a projection>), misuse <count>".

#if defined(_WIN32)
#define NOMINMAX
#include <windows.h>
#define STUB_EXPORT __declspec(dllexport)
#else
#include <dlfcn.h>
#define STUB_EXPORT __attribute__((visibility("default")))
#endif

#include <vulkan/vulkan.h>
#define XR_USE_GRAPHICS_API_VULKAN
#include <openxr/openxr.h>
#include <openxr/openxr_platform.h>
#include <openxr/openxr_loader_negotiation.h>

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <deque>
#include <string>
#include <thread>
#include <vector>

namespace
{
    // ---- the script
    struct Script
    {
        int readyMs = 300;
        int unfocusFrame = -1;
        int refocusFrame = -1;
        int recentreFrame = -1;
        int focusFrame = -1;
        int moveFrame = -1;
        int exitFrame = -1;
        std::vector<int> presses;
        std::vector<int> turns;
        std::vector<int> steers;
        std::vector<int> paces;
        bool noInput = false;
        int maxSize = 0;
        int gpu = 0;
        bool gpuEarlyFail = false;
    };

    // How long a scripted press and a scripted push of the stick last, in frames.
    const int PRESS_FRAMES = 5;
    const int TURN_FRAMES = 30;

    std::vector<int> ReadList(const std::string& text)
    {
        std::vector<int> list;
        size_t start = 0;
        while (start < text.size())
        {
            size_t end = text.find(',', start);
            if (end == std::string::npos)
                end = text.size();
            list.push_back(atoi(text.substr(start, end - start).c_str()));
            start = end + 1;
        }
        return list;
    }

    Script ReadScript()
    {
        Script s;
        const char* text = getenv("NTG_XR_STUB");
        std::string all = text ? text : "";
        size_t start = 0;
        while (start < all.size())
        {
            size_t end = all.find(';', start);
            if (end == std::string::npos)
                end = all.size();
            std::string pair = all.substr(start, end - start);
            size_t eq = pair.find('=');
            if (eq != std::string::npos)
            {
                std::string key = pair.substr(0, eq);
                int value = atoi(pair.c_str() + eq + 1);
                if (key == "ready_ms")
                    s.readyMs = value;
                else if (key == "unfocus_frame")
                    s.unfocusFrame = value;
                else if (key == "refocus_frame")
                    s.refocusFrame = value;
                else if (key == "recentre_frame")
                    s.recentreFrame = value;
                else if (key == "focus_frame")
                    s.focusFrame = value;
                else if (key == "move_frame")
                    s.moveFrame = value;
                else if (key == "exit_frame")
                    s.exitFrame = value;
                else if (key == "press")
                    s.presses = ReadList(pair.substr(eq + 1));
                else if (key == "turn")
                    s.turns = ReadList(pair.substr(eq + 1));
                else if (key == "steer")
                    s.steers = ReadList(pair.substr(eq + 1));
                else if (key == "pace")
                    s.paces = ReadList(pair.substr(eq + 1));
                else if (key == "no_input")
                    s.noInput = value != 0;
                else if (key == "max_size")
                    s.maxSize = value;
                else if (key == "gpu")
                    s.gpu = value;
                else if (key == "gpu_early_fail")
                    s.gpuEarlyFail = value != 0;
                else
                    fprintf(stderr, "OpenXR stub: unknown script key %s\n", key.c_str());
            }
            start = end + 1;
        }
        return s;
    }

    // ---- state (one instance, one session, one swapchain: what the examples make)
    struct Object
    {
        int kind;
    };
    Object g_InstanceObject = { 1 };
    Object g_SessionObject = { 2 };
    Object g_SpaceObject = { 3 };
    Object g_SwapchainObject = { 4 };
    XrInstance g_Instance = XR_NULL_HANDLE;
    XrSession g_Session = XR_NULL_HANDLE;
    XrSwapchain g_Swapchain = XR_NULL_HANDLE;

    Script g_Script;
    std::deque<XrEventDataBuffer> g_Events;
    XrSessionState g_State = XR_SESSION_STATE_UNKNOWN;
    bool g_Running = false;
    std::chrono::steady_clock::time_point g_SessionMade;
    bool g_ReadySent = false;
    bool g_FrameWaited = false;
    bool g_FrameBegun = false;
    int g_FramesEnded = 0;
    int g_FramesWithLayers = 0;
    int g_Misuse = 0;
    bool g_Recentred = false;
    bool g_Moved = false;
    XrTime g_DisplayTime = 0;
    XrFovf g_LocatedFov[2] = {};

    // the controllers' actions: the set attached, the states as of the last xrSyncActions
    Object g_ActionSetObject = { 5 };
    Object g_ButtonObject = { 6 };
    std::vector<std::string> g_Paths;
    bool g_ActionsAttached = false;
    bool g_ActionsSynced = false;
    bool g_ActionsActive = false;
    bool g_ButtonDown = false;
    bool g_ButtonChanged = false;
    // The sticks' axes: the input a float action must be bound to, to read it (its action's handle is its object).
    struct Stick
    {
        Object object;
        const char* hand;
        const char* axis;
        XrAction bound = XR_NULL_HANDLE;
        float value = 0.0f;
        bool changed = false;
    };
    Stick g_Sticks[] = {
        { { 7 }, "/user/hand/right/input/", "/x" },
        { { 8 }, "/user/hand/left/input/", "/x" },
        { { 9 }, "/user/hand/left/input/", "/y" },
    };
    // The float actions made so far (a handle each: the binding suggested says which stick it reads).
    Object g_FloatActions[8] = {};
    int g_FloatActionCount = 0;

    // the swapchain's images, which acquired (-1: none), waited for
    int g_Acquired = -1;
    bool g_Waited = false;
    uint32_t g_NextImage = 0;
    uint32_t g_Width = 0;
    uint32_t g_Height = 0;

    // Vulkan (from the session's binding)
    void* g_VulkanLibrary = nullptr;
    PFN_vkGetInstanceProcAddr g_vkGetInstanceProcAddr = nullptr;
    VkInstance g_VkInstance = VK_NULL_HANDLE;
    VkPhysicalDevice g_VkPhysicalDevice = VK_NULL_HANDLE;
    VkDevice g_VkDevice = VK_NULL_HANDLE;
    uint32_t g_QueueFamily = 0;
    uint32_t g_QueueIndex = 0;
    std::vector<VkImage> g_Images;
    std::vector<VkDeviceMemory> g_Memories;

    const uint32_t VIEW_WIDTH = 512;
    const uint32_t VIEW_HEIGHT = 512;
    const float IPD = 0.063f;

    void Misuse(const char* what)
    {
        g_Misuse++;
        fprintf(stderr, "OpenXR stub: misuse: %s\n", what);
        fflush(stderr);
    }

    XrTime Now()
    {
        return (XrTime)std::chrono::duration_cast<std::chrono::nanoseconds>(std::chrono::steady_clock::now().time_since_epoch()).count();
    }

    void QueueState(XrSessionState state)
    {
        XrEventDataBuffer buffer = { XR_TYPE_EVENT_DATA_BUFFER };
        auto& changed = *reinterpret_cast<XrEventDataSessionStateChanged*>(&buffer);
        changed.type = XR_TYPE_EVENT_DATA_SESSION_STATE_CHANGED;
        changed.next = nullptr;
        changed.session = g_Session;
        changed.state = state;
        changed.time = Now();
        g_Events.push_back(buffer);
    }

    void QueueSpaceChange()
    {
        XrEventDataBuffer buffer = { XR_TYPE_EVENT_DATA_BUFFER };
        auto& change = *reinterpret_cast<XrEventDataReferenceSpaceChangePending*>(&buffer);
        change.type = XR_TYPE_EVENT_DATA_REFERENCE_SPACE_CHANGE_PENDING;
        change.next = nullptr;
        change.session = g_Session;
        change.referenceSpaceType = XR_REFERENCE_SPACE_TYPE_LOCAL;
        change.changeTime = Now();
        change.poseValid = XR_TRUE;
        change.poseInPreviousSpace.orientation.w = 1.0f;
        g_Events.push_back(buffer);
    }

    // The script's steps due after frame `frames` ended.
    void FrameEnded(int frames)
    {
        if (frames == g_Script.unfocusFrame)
            QueueState(XR_SESSION_STATE_VISIBLE);
        if (frames == g_Script.refocusFrame || frames == g_Script.focusFrame)
            QueueState(XR_SESSION_STATE_FOCUSED);
        if (frames == g_Script.recentreFrame)
        {
            g_Recentred = true;
            QueueSpaceChange();
        }
        if (frames == g_Script.moveFrame)
            g_Moved = true;
        if (frames == g_Script.exitFrame)
        {
            QueueState(XR_SESSION_STATE_VISIBLE);
            QueueState(XR_SESSION_STATE_SYNCHRONIZED);
            QueueState(XR_SESSION_STATE_STOPPING);
        }
    }

    // The head in LOCAL: its centre and its yaw (radians, positive to the left), before and after the recentre.
    void HeadPose(float* centre, float* yaw)
    {
        centre[0] = 0.1f;
        centre[1] = 0.05f;
        centre[2] = -0.08f;
        *yaw = 25.0f * 3.14159265f / 180.0f;
        if (g_Recentred || g_Moved)
        {
            centre[0] += 0.4f;
            centre[2] -= 0.3f;
            *yaw += 40.0f * 3.14159265f / 180.0f;
        }
    }

    bool SameFov(const XrFovf& a, const XrFovf& b)
    {
        return a.angleLeft == b.angleLeft && a.angleRight == b.angleRight && a.angleUp == b.angleUp && a.angleDown == b.angleDown;
    }

    // ---- Vulkan
    template <typename F>
    F InstanceProc(const char* name)
    {
        return reinterpret_cast<F>(g_vkGetInstanceProcAddr(g_VkInstance, name));
    }

    template <typename F>
    F DeviceProc(const char* name)
    {
        auto getDeviceProcAddr = InstanceProc<PFN_vkGetDeviceProcAddr>("vkGetDeviceProcAddr");
        return reinterpret_cast<F>(getDeviceProcAddr(g_VkDevice, name));
    }

    bool LoadVulkan()
    {
        if (g_vkGetInstanceProcAddr)
            return true;
#if defined(_WIN32)
        HMODULE module = LoadLibraryA("vulkan-1.dll");
        g_VulkanLibrary = module;
        if (module)
            g_vkGetInstanceProcAddr = (PFN_vkGetInstanceProcAddr)(void*)GetProcAddress(module, "vkGetInstanceProcAddr");
#else
        g_VulkanLibrary = dlopen("libvulkan.so.1", RTLD_NOW | RTLD_LOCAL);
        if (g_VulkanLibrary)
            g_vkGetInstanceProcAddr = (PFN_vkGetInstanceProcAddr)dlsym(g_VulkanLibrary, "vkGetInstanceProcAddr");
#endif
        return g_vkGetInstanceProcAddr != nullptr;
    }

    // The headset's GPU: the script's gpu=<n>-th of the real ones (not a layered D3D12 one), as NRI ranks them:
    // discrete first, then by device-local memory.
    VkPhysicalDevice ChoosePhysicalDevice(VkInstance instance)
    {
        g_VkInstance = instance;
        auto enumerate = InstanceProc<PFN_vkEnumeratePhysicalDevices>("vkEnumeratePhysicalDevices");
        auto properties = InstanceProc<PFN_vkGetPhysicalDeviceProperties>("vkGetPhysicalDeviceProperties");
        auto memory = InstanceProc<PFN_vkGetPhysicalDeviceMemoryProperties>("vkGetPhysicalDeviceMemoryProperties");
        uint32_t count = 0;
        enumerate(instance, &count, nullptr);
        std::vector<VkPhysicalDevice> devices(count);
        enumerate(instance, &count, devices.data());
        struct Ranked
        {
            VkPhysicalDevice device;
            int rank;
            VkDeviceSize memory;
        };
        std::vector<Ranked> ranked;
        std::vector<Ranked> layered;
        for (VkPhysicalDevice device : devices)
        {
            VkPhysicalDeviceProperties p = {};
            properties(device, &p);
            int rank = p.deviceType == VK_PHYSICAL_DEVICE_TYPE_DISCRETE_GPU ? 3 : p.deviceType == VK_PHYSICAL_DEVICE_TYPE_INTEGRATED_GPU ? 2 : 1;
            VkPhysicalDeviceMemoryProperties m = {};
            memory(device, &m);
            VkDeviceSize local = 0;
            for (uint32_t i = 0; i < m.memoryHeapCount; i++)
                if (m.memoryHeaps[i].flags & VK_MEMORY_HEAP_DEVICE_LOCAL_BIT)
                    local += m.memoryHeaps[i].size;
            (strncmp(p.deviceName, "Microsoft Direct3D12", 20) == 0 ? layered : ranked).push_back({ device, rank, local });
        }
        if (ranked.empty())
            ranked = layered;
        if (ranked.empty())
            return VK_NULL_HANDLE;
        std::stable_sort(ranked.begin(), ranked.end(), [](const Ranked& a, const Ranked& b)
            { return a.rank != b.rank ? a.rank > b.rank : a.memory > b.memory; });
        if (g_Script.gpu < 0 || (size_t)g_Script.gpu >= ranked.size())
        {
            fprintf(stderr, "OpenXR stub: no GPU %d\n", g_Script.gpu);
            return ranked[0].device;
        }
        return ranked[g_Script.gpu].device;
    }

    void DestroyImages()
    {
        if (g_VkDevice == VK_NULL_HANDLE)
            return;
        auto destroyImage = DeviceProc<PFN_vkDestroyImage>("vkDestroyImage");
        auto freeMemory = DeviceProc<PFN_vkFreeMemory>("vkFreeMemory");
        for (VkImage image : g_Images)
            destroyImage(g_VkDevice, image, nullptr);
        for (VkDeviceMemory memory : g_Memories)
            freeMemory(g_VkDevice, memory, nullptr);
        g_Images.clear();
        g_Memories.clear();
    }

    // Three images of width x height, 2 layers, in COLOR_ATTACHMENT_OPTIMAL (as the extension hands them over).
    bool CreateImages(int64_t format, uint32_t width, uint32_t height, XrSwapchainUsageFlags usage)
    {
        auto createImage = DeviceProc<PFN_vkCreateImage>("vkCreateImage");
        auto requirements = DeviceProc<PFN_vkGetImageMemoryRequirements>("vkGetImageMemoryRequirements");
        auto allocate = DeviceProc<PFN_vkAllocateMemory>("vkAllocateMemory");
        auto bind = DeviceProc<PFN_vkBindImageMemory>("vkBindImageMemory");
        auto memoryProperties = InstanceProc<PFN_vkGetPhysicalDeviceMemoryProperties>("vkGetPhysicalDeviceMemoryProperties");
        VkPhysicalDeviceMemoryProperties memory = {};
        memoryProperties(g_VkPhysicalDevice, &memory);
        VkImageUsageFlags vkUsage = 0;
        if (usage & XR_SWAPCHAIN_USAGE_COLOR_ATTACHMENT_BIT)
            vkUsage |= VK_IMAGE_USAGE_COLOR_ATTACHMENT_BIT;
        if (usage & XR_SWAPCHAIN_USAGE_SAMPLED_BIT)
            vkUsage |= VK_IMAGE_USAGE_SAMPLED_BIT;
        if (usage & XR_SWAPCHAIN_USAGE_TRANSFER_SRC_BIT)
            vkUsage |= VK_IMAGE_USAGE_TRANSFER_SRC_BIT;
        if (usage & XR_SWAPCHAIN_USAGE_TRANSFER_DST_BIT)
            vkUsage |= VK_IMAGE_USAGE_TRANSFER_DST_BIT;
        for (int i = 0; i < 3; i++)
        {
            VkImageCreateInfo info = { VK_STRUCTURE_TYPE_IMAGE_CREATE_INFO };
            info.imageType = VK_IMAGE_TYPE_2D;
            info.format = (VkFormat)format;
            info.extent = { width, height, 1 };
            info.mipLevels = 1;
            info.arrayLayers = 2;
            info.samples = VK_SAMPLE_COUNT_1_BIT;
            info.tiling = VK_IMAGE_TILING_OPTIMAL;
            info.usage = vkUsage;
            info.initialLayout = VK_IMAGE_LAYOUT_UNDEFINED;
            VkImage image = VK_NULL_HANDLE;
            if (createImage(g_VkDevice, &info, nullptr, &image) != VK_SUCCESS)
                return false;
            g_Images.push_back(image);
            VkMemoryRequirements needs = {};
            requirements(g_VkDevice, image, &needs);
            uint32_t type = UINT32_MAX;
            for (uint32_t t = 0; t < memory.memoryTypeCount && type == UINT32_MAX; t++)
                if ((needs.memoryTypeBits & (1u << t)) && (memory.memoryTypes[t].propertyFlags & VK_MEMORY_PROPERTY_DEVICE_LOCAL_BIT))
                    type = t;
            if (type == UINT32_MAX)
                return false;
            VkMemoryAllocateInfo allocation = { VK_STRUCTURE_TYPE_MEMORY_ALLOCATE_INFO };
            allocation.allocationSize = needs.size;
            allocation.memoryTypeIndex = type;
            VkDeviceMemory deviceMemory = VK_NULL_HANDLE;
            if (allocate(g_VkDevice, &allocation, nullptr, &deviceMemory) != VK_SUCCESS)
                return false;
            g_Memories.push_back(deviceMemory);
            if (bind(g_VkDevice, image, deviceMemory, 0) != VK_SUCCESS)
                return false;
        }

        // into COLOR_ATTACHMENT_OPTIMAL, on the session's queue
        auto createPool = DeviceProc<PFN_vkCreateCommandPool>("vkCreateCommandPool");
        auto destroyPool = DeviceProc<PFN_vkDestroyCommandPool>("vkDestroyCommandPool");
        auto allocateBuffers = DeviceProc<PFN_vkAllocateCommandBuffers>("vkAllocateCommandBuffers");
        auto beginBuffer = DeviceProc<PFN_vkBeginCommandBuffer>("vkBeginCommandBuffer");
        auto endBuffer = DeviceProc<PFN_vkEndCommandBuffer>("vkEndCommandBuffer");
        auto barrier = DeviceProc<PFN_vkCmdPipelineBarrier>("vkCmdPipelineBarrier");
        auto getQueue = DeviceProc<PFN_vkGetDeviceQueue>("vkGetDeviceQueue");
        auto submit = DeviceProc<PFN_vkQueueSubmit>("vkQueueSubmit");
        auto waitIdle = DeviceProc<PFN_vkQueueWaitIdle>("vkQueueWaitIdle");
        VkCommandPoolCreateInfo poolInfo = { VK_STRUCTURE_TYPE_COMMAND_POOL_CREATE_INFO };
        poolInfo.queueFamilyIndex = g_QueueFamily;
        VkCommandPool pool = VK_NULL_HANDLE;
        if (createPool(g_VkDevice, &poolInfo, nullptr, &pool) != VK_SUCCESS)
            return false;
        VkCommandBufferAllocateInfo bufferInfo = { VK_STRUCTURE_TYPE_COMMAND_BUFFER_ALLOCATE_INFO };
        bufferInfo.commandPool = pool;
        bufferInfo.level = VK_COMMAND_BUFFER_LEVEL_PRIMARY;
        bufferInfo.commandBufferCount = 1;
        VkCommandBuffer commandBuffer = VK_NULL_HANDLE;
        allocateBuffers(g_VkDevice, &bufferInfo, &commandBuffer);
        VkCommandBufferBeginInfo begin = { VK_STRUCTURE_TYPE_COMMAND_BUFFER_BEGIN_INFO };
        begin.flags = VK_COMMAND_BUFFER_USAGE_ONE_TIME_SUBMIT_BIT;
        beginBuffer(commandBuffer, &begin);
        std::vector<VkImageMemoryBarrier> barriers;
        for (VkImage image : g_Images)
        {
            VkImageMemoryBarrier b = { VK_STRUCTURE_TYPE_IMAGE_MEMORY_BARRIER };
            b.srcAccessMask = 0;
            b.dstAccessMask = VK_ACCESS_COLOR_ATTACHMENT_WRITE_BIT;
            b.oldLayout = VK_IMAGE_LAYOUT_UNDEFINED;
            b.newLayout = VK_IMAGE_LAYOUT_COLOR_ATTACHMENT_OPTIMAL;
            b.srcQueueFamilyIndex = VK_QUEUE_FAMILY_IGNORED;
            b.dstQueueFamilyIndex = VK_QUEUE_FAMILY_IGNORED;
            b.image = image;
            b.subresourceRange = { VK_IMAGE_ASPECT_COLOR_BIT, 0, 1, 0, 2 };
            barriers.push_back(b);
        }
        barrier(commandBuffer, VK_PIPELINE_STAGE_TOP_OF_PIPE_BIT, VK_PIPELINE_STAGE_COLOR_ATTACHMENT_OUTPUT_BIT, 0, 0, nullptr, 0, nullptr,
            (uint32_t)barriers.size(), barriers.data());
        endBuffer(commandBuffer);
        VkQueue queue = VK_NULL_HANDLE;
        getQueue(g_VkDevice, g_QueueFamily, g_QueueIndex, &queue);
        VkSubmitInfo submitInfo = { VK_STRUCTURE_TYPE_SUBMIT_INFO };
        submitInfo.commandBufferCount = 1;
        submitInfo.pCommandBuffers = &commandBuffer;
        submit(queue, 1, &submitInfo, VK_NULL_HANDLE);
        waitIdle(queue);
        destroyPool(g_VkDevice, pool, nullptr);
        return true;
    }

    // ---- the functions
    XrResult XRAPI_CALL EnumerateInstanceExtensionProperties(const char* layerName, uint32_t capacity, uint32_t* count,
        XrExtensionProperties* properties)
    {
        const char* names[] = { XR_KHR_VULKAN_ENABLE_EXTENSION_NAME };
        *count = 1;
        if (capacity == 0)
            return XR_SUCCESS;
        if (capacity < 1)
            return XR_ERROR_SIZE_INSUFFICIENT;
        strncpy(properties[0].extensionName, names[0], XR_MAX_EXTENSION_NAME_SIZE - 1);
        properties[0].extensionVersion = 8;
        return XR_SUCCESS;
    }

    XrResult XRAPI_CALL CreateInstance(const XrInstanceCreateInfo* info, XrInstance* instance)
    {
        if (g_Instance != XR_NULL_HANDLE)
            return XR_ERROR_LIMIT_REACHED;
        for (uint32_t i = 0; i < info->enabledExtensionCount; i++)
            if (strcmp(info->enabledExtensionNames[i], XR_KHR_VULKAN_ENABLE_EXTENSION_NAME) != 0)
                return XR_ERROR_EXTENSION_NOT_PRESENT;
        g_Script = ReadScript();
        g_Instance = reinterpret_cast<XrInstance>(&g_InstanceObject);
        *instance = g_Instance;
        return XR_SUCCESS;
    }

    XrResult XRAPI_CALL DestroyInstance(XrInstance)
    {
        fprintf(stderr, "OpenXR stub: frames %d (layers %d), misuse %d\n", g_FramesEnded, g_FramesWithLayers, g_Misuse);
        fflush(stderr);
        g_Instance = XR_NULL_HANDLE;
        return XR_SUCCESS;
    }

    XrResult XRAPI_CALL ResultToString(XrInstance, XrResult value, char buffer[XR_MAX_RESULT_STRING_SIZE])
    {
        snprintf(buffer, XR_MAX_RESULT_STRING_SIZE, "XR_RESULT_%d", (int)value);
        return XR_SUCCESS;
    }

    XrResult XRAPI_CALL GetSystem(XrInstance, const XrSystemGetInfo* info, XrSystemId* system)
    {
        if (info->formFactor != XR_FORM_FACTOR_HEAD_MOUNTED_DISPLAY)
            return XR_ERROR_FORM_FACTOR_UNSUPPORTED;
        *system = 1;
        return XR_SUCCESS;
    }

    XrResult XRAPI_CALL EnumerateViewConfigurationViews(XrInstance, XrSystemId, XrViewConfigurationType type, uint32_t capacity,
        uint32_t* count, XrViewConfigurationView* views)
    {
        if (type != XR_VIEW_CONFIGURATION_TYPE_PRIMARY_STEREO)
            return XR_ERROR_VIEW_CONFIGURATION_TYPE_UNSUPPORTED;
        *count = 2;
        if (capacity == 0)
            return XR_SUCCESS;
        if (capacity < 2)
            return XR_ERROR_SIZE_INSUFFICIENT;
        for (int k = 0; k < 2; k++)
        {
            views[k].recommendedImageRectWidth = VIEW_WIDTH;
            views[k].recommendedImageRectHeight = VIEW_HEIGHT;
            views[k].maxImageRectWidth = g_Script.maxSize > 0 ? (uint32_t)g_Script.maxSize : VIEW_WIDTH * 2;
            views[k].maxImageRectHeight = g_Script.maxSize > 0 ? (uint32_t)g_Script.maxSize : VIEW_HEIGHT * 2;
            views[k].recommendedSwapchainSampleCount = 1;
            views[k].maxSwapchainSampleCount = 1;
        }
        return XR_SUCCESS;
    }

    XrResult XRAPI_CALL GetVulkanExtensions(XrInstance, XrSystemId, uint32_t capacity, uint32_t* count, char* buffer)
    {
        *count = 1;
        if (capacity == 0)
            return XR_SUCCESS;
        buffer[0] = '\0';
        return XR_SUCCESS;
    }

    XrResult XRAPI_CALL GetVulkanGraphicsRequirements(XrInstance, XrSystemId, XrGraphicsRequirementsVulkanKHR* requirements)
    {
        requirements->minApiVersionSupported = XR_MAKE_VERSION(1, 0, 0);
        requirements->maxApiVersionSupported = XR_MAKE_VERSION(1, 4, 0);
        return XR_SUCCESS;
    }

    XrResult XRAPI_CALL GetVulkanGraphicsDevice(XrInstance, XrSystemId, VkInstance instance, VkPhysicalDevice* device)
    {
        static int calls = 0;
        if ((calls++ == 0 && g_Script.gpuEarlyFail) || !LoadVulkan())
            return XR_ERROR_RUNTIME_FAILURE;
        *device = ChoosePhysicalDevice(instance);
        return *device ? XR_SUCCESS : XR_ERROR_RUNTIME_FAILURE;
    }

    XrResult XRAPI_CALL CreateSession(XrInstance, const XrSessionCreateInfo* info, XrSession* session)
    {
        const auto* binding = static_cast<const XrGraphicsBindingVulkanKHR*>(info->next);
        if (!binding || binding->type != XR_TYPE_GRAPHICS_BINDING_VULKAN_KHR || !LoadVulkan())
            return XR_ERROR_GRAPHICS_DEVICE_INVALID;
        g_VkInstance = binding->instance;
        g_VkPhysicalDevice = binding->physicalDevice;
        g_VkDevice = binding->device;
        g_QueueFamily = binding->queueFamilyIndex;
        g_QueueIndex = binding->queueIndex;
        g_Session = reinterpret_cast<XrSession>(&g_SessionObject);
        g_SessionMade = std::chrono::steady_clock::now();
        g_ReadySent = false;
        QueueState(XR_SESSION_STATE_IDLE);
        *session = g_Session;
        return XR_SUCCESS;
    }

    XrResult XRAPI_CALL DestroySession(XrSession)
    {
        g_Session = XR_NULL_HANDLE;
        g_Running = false;
        return XR_SUCCESS;
    }

    XrResult XRAPI_CALL CreateReferenceSpace(XrSession, const XrReferenceSpaceCreateInfo* info, XrSpace* space)
    {
        if (info->referenceSpaceType != XR_REFERENCE_SPACE_TYPE_LOCAL)
            return XR_ERROR_REFERENCE_SPACE_UNSUPPORTED;
        *space = reinterpret_cast<XrSpace>(&g_SpaceObject);
        return XR_SUCCESS;
    }

    XrResult XRAPI_CALL DestroySpace(XrSpace)
    {
        return XR_SUCCESS;
    }

    XrResult XRAPI_CALL PollEvent(XrInstance, XrEventDataBuffer* event)
    {
        if (!g_ReadySent && g_Session != XR_NULL_HANDLE && g_State == XR_SESSION_STATE_IDLE
            && std::chrono::steady_clock::now() - g_SessionMade >= std::chrono::milliseconds(g_Script.readyMs))
        {
            g_ReadySent = true;
            QueueState(XR_SESSION_STATE_READY);
        }
        if (g_Events.empty())
            return XR_EVENT_UNAVAILABLE;
        *event = g_Events.front();
        g_Events.pop_front();
        if (event->type == XR_TYPE_EVENT_DATA_SESSION_STATE_CHANGED)
            g_State = reinterpret_cast<XrEventDataSessionStateChanged*>(event)->state;
        return XR_SUCCESS;
    }

    XrResult XRAPI_CALL BeginSession(XrSession, const XrSessionBeginInfo* info)
    {
        if (g_State != XR_SESSION_STATE_READY)
            return XR_ERROR_SESSION_NOT_READY;
        if (info->primaryViewConfigurationType != XR_VIEW_CONFIGURATION_TYPE_PRIMARY_STEREO)
            return XR_ERROR_VIEW_CONFIGURATION_TYPE_UNSUPPORTED;
        g_Running = true;
        QueueState(XR_SESSION_STATE_SYNCHRONIZED);
        QueueState(XR_SESSION_STATE_VISIBLE);
        if (g_Script.focusFrame < 0)
            QueueState(XR_SESSION_STATE_FOCUSED);
        return XR_SUCCESS;
    }

    XrResult XRAPI_CALL EndSession(XrSession)
    {
        if (g_State != XR_SESSION_STATE_STOPPING)
        {
            Misuse("xrEndSession outside STOPPING");
            return XR_ERROR_SESSION_NOT_STOPPING;
        }
        g_Running = false;
        QueueState(XR_SESSION_STATE_IDLE);
        QueueState(XR_SESSION_STATE_EXITING);
        return XR_SUCCESS;
    }

    XrResult XRAPI_CALL WaitFrame(XrSession, const XrFrameWaitInfo*, XrFrameState* state)
    {
        if (!g_Running)
        {
            Misuse("xrWaitFrame outside a running session");
            return XR_ERROR_SESSION_NOT_RUNNING;
        }
        // (72 Hz)
        std::this_thread::sleep_for(std::chrono::microseconds(13889));
        g_FrameWaited = true;
        g_DisplayTime = Now() + 13889000;
        state->predictedDisplayTime = g_DisplayTime;
        state->predictedDisplayPeriod = 13889000;
        state->shouldRender = (g_State == XR_SESSION_STATE_VISIBLE || g_State == XR_SESSION_STATE_FOCUSED) ? XR_TRUE : XR_FALSE;
        return XR_SUCCESS;
    }

    XrResult XRAPI_CALL BeginFrame(XrSession, const XrFrameBeginInfo*)
    {
        if (!g_Running)
        {
            Misuse("xrBeginFrame outside a running session");
            return XR_ERROR_SESSION_NOT_RUNNING;
        }
        if (!g_FrameWaited)
        {
            Misuse("xrBeginFrame without xrWaitFrame");
            return XR_ERROR_CALL_ORDER_INVALID;
        }
        g_FrameWaited = false;
        XrResult result = g_FrameBegun ? XR_FRAME_DISCARDED : XR_SUCCESS;
        if (g_FrameBegun)
            Misuse("xrBeginFrame twice without xrEndFrame");
        g_FrameBegun = true;
        return result;
    }

    XrResult XRAPI_CALL LocateViews(XrSession, const XrViewLocateInfo* info, XrViewState* viewState, uint32_t capacity, uint32_t* count,
        XrView* views)
    {
        *count = 2;
        if (capacity == 0)
            return XR_SUCCESS;
        if (capacity < 2)
            return XR_ERROR_SIZE_INSUFFICIENT;
        if (info->space != reinterpret_cast<XrSpace>(&g_SpaceObject))
            return XR_ERROR_HANDLE_INVALID;
        viewState->viewStateFlags = XR_VIEW_STATE_POSITION_VALID_BIT | XR_VIEW_STATE_ORIENTATION_VALID_BIT
            | XR_VIEW_STATE_POSITION_TRACKED_BIT | XR_VIEW_STATE_ORIENTATION_TRACKED_BIT;
        float centre[3];
        float yaw = 0.0f;
        HeadPose(centre, &yaw);
        // yaw about +y (positive turns left: -z towards -x); right = (cos, 0, -sin)
        const float qy = sinf(yaw * 0.5f);
        const float qw = cosf(yaw * 0.5f);
        const float rightX = cosf(yaw);
        const float rightZ = -sinf(yaw);
        const XrFovf fov[2] = { { -0.942478f, 0.698132f, 0.733038f, -0.942478f }, { -0.698132f, 0.942478f, 0.733038f, -0.942478f } };
        for (int k = 0; k < 2; k++)
        {
            const float side = k == 0 ? -0.5f : 0.5f;
            views[k].type = XR_TYPE_VIEW;
            views[k].next = nullptr;
            views[k].pose.position = { centre[0] + side * IPD * rightX, centre[1], centre[2] + side * IPD * rightZ };
            views[k].pose.orientation = { 0.0f, qy, 0.0f, qw };
            views[k].fov = fov[k];
            g_LocatedFov[k] = fov[k];
        }
        return XR_SUCCESS;
    }

    XrResult XRAPI_CALL EnumerateSwapchainFormats(XrSession, uint32_t capacity, uint32_t* count, int64_t* formats)
    {
        *count = 2;
        if (capacity == 0)
            return XR_SUCCESS;
        if (capacity < 2)
            return XR_ERROR_SIZE_INSUFFICIENT;
        formats[0] = VK_FORMAT_R8G8B8A8_SRGB;
        formats[1] = VK_FORMAT_B8G8R8A8_SRGB;
        return XR_SUCCESS;
    }

    XrResult XRAPI_CALL CreateSwapchain(XrSession, const XrSwapchainCreateInfo* info, XrSwapchain* swapchain)
    {
        if (g_Swapchain != XR_NULL_HANDLE)
            return XR_ERROR_LIMIT_REACHED;
        if (info->arraySize != 2 || info->faceCount != 1 || info->mipCount != 1 || info->sampleCount != 1)
            return XR_ERROR_VALIDATION_FAILURE;
        if (!CreateImages(info->format, info->width, info->height, info->usageFlags))
        {
            DestroyImages();
            return XR_ERROR_RUNTIME_FAILURE;
        }
        g_Width = info->width;
        g_Height = info->height;
        g_Acquired = -1;
        g_Waited = false;
        g_NextImage = 0;
        g_Swapchain = reinterpret_cast<XrSwapchain>(&g_SwapchainObject);
        *swapchain = g_Swapchain;
        return XR_SUCCESS;
    }

    XrResult XRAPI_CALL DestroySwapchain(XrSwapchain)
    {
        DestroyImages();
        g_Swapchain = XR_NULL_HANDLE;
        return XR_SUCCESS;
    }

    XrResult XRAPI_CALL EnumerateSwapchainImages(XrSwapchain, uint32_t capacity, uint32_t* count, XrSwapchainImageBaseHeader* images)
    {
        *count = (uint32_t)g_Images.size();
        if (capacity == 0)
            return XR_SUCCESS;
        if (capacity < g_Images.size())
            return XR_ERROR_SIZE_INSUFFICIENT;
        auto* vulkan = reinterpret_cast<XrSwapchainImageVulkanKHR*>(images);
        for (size_t i = 0; i < g_Images.size(); i++)
            vulkan[i].image = g_Images[i];
        return XR_SUCCESS;
    }

    XrResult XRAPI_CALL AcquireSwapchainImage(XrSwapchain, const XrSwapchainImageAcquireInfo*, uint32_t* index)
    {
        if (g_Acquired >= 0)
        {
            Misuse("xrAcquireSwapchainImage with an image still acquired");
            return XR_ERROR_CALL_ORDER_INVALID;
        }
        g_Acquired = (int)g_NextImage;
        g_NextImage = (g_NextImage + 1) % (uint32_t)g_Images.size();
        g_Waited = false;
        *index = (uint32_t)g_Acquired;
        return XR_SUCCESS;
    }

    XrResult XRAPI_CALL WaitSwapchainImage(XrSwapchain, const XrSwapchainImageWaitInfo*)
    {
        if (g_Acquired < 0)
        {
            Misuse("xrWaitSwapchainImage without an image acquired");
            return XR_ERROR_CALL_ORDER_INVALID;
        }
        g_Waited = true;
        return XR_SUCCESS;
    }

    XrResult XRAPI_CALL ReleaseSwapchainImage(XrSwapchain, const XrSwapchainImageReleaseInfo*)
    {
        if (g_Acquired < 0 || !g_Waited)
        {
            Misuse("xrReleaseSwapchainImage without an image acquired and waited for");
            return XR_ERROR_CALL_ORDER_INVALID;
        }
        g_Acquired = -1;
        g_Waited = false;
        return XR_SUCCESS;
    }

    XrResult XRAPI_CALL EndFrame(XrSession, const XrFrameEndInfo* info)
    {
        if (!g_FrameBegun)
        {
            Misuse("xrEndFrame without xrBeginFrame");
            return XR_ERROR_CALL_ORDER_INVALID;
        }
        g_FrameBegun = false;
        if (info->displayTime != g_DisplayTime)
            Misuse("xrEndFrame with another display time than xrWaitFrame's");
        if (info->layerCount > 0)
        {
            const auto* layer = reinterpret_cast<const XrCompositionLayerProjection*>(info->layers[0]);
            if (info->layerCount != 1 || layer->type != XR_TYPE_COMPOSITION_LAYER_PROJECTION || layer->viewCount != 2)
                Misuse("xrEndFrame: not one projection layer of two views");
            else
            {
                for (uint32_t k = 0; k < 2; k++)
                {
                    const XrCompositionLayerProjectionView& view = layer->views[k];
                    if (view.subImage.swapchain != g_Swapchain || view.subImage.imageArrayIndex != k)
                        Misuse("xrEndFrame: view k isn't the swapchain's layer k");
                    if (view.subImage.imageRect.extent.width != (int32_t)g_Width || view.subImage.imageRect.extent.height != (int32_t)g_Height)
                        Misuse("xrEndFrame: a view's rectangle isn't the swapchain's size");
                    if (!SameFov(view.fov, g_LocatedFov[k]))
                        Misuse("xrEndFrame: a view's angles aren't the located ones");
                }
            }
            if (g_Acquired >= 0)
                Misuse("xrEndFrame with an image still acquired");
            g_FramesWithLayers++;
        }
        g_FramesEnded++;
        FrameEnded(g_FramesEnded);
        return XR_SUCCESS;
    }

    // ---- the controllers: one action set with a boolean and a float action, both the right hand's
    XrResult XRAPI_CALL StringToPath(XrInstance, const char* text, XrPath* path)
    {
        for (size_t i = 0; i < g_Paths.size(); i++)
        {
            if (g_Paths[i] == text)
            {
                *path = i + 1;
                return XR_SUCCESS;
            }
        }
        g_Paths.push_back(text);
        *path = g_Paths.size();
        return XR_SUCCESS;
    }

    XrResult XRAPI_CALL CreateActionSet(XrInstance, const XrActionSetCreateInfo*, XrActionSet* set)
    {
        if (g_Script.noInput)
            return XR_ERROR_RUNTIME_FAILURE;
        *set = reinterpret_cast<XrActionSet>(&g_ActionSetObject);
        g_FloatActionCount = 0;
        return XR_SUCCESS;
    }

    XrResult XRAPI_CALL DestroyActionSet(XrActionSet)
    {
        return XR_SUCCESS;
    }

    XrResult XRAPI_CALL CreateAction(XrActionSet, const XrActionCreateInfo* info, XrAction* action)
    {
        if (g_ActionsAttached)
        {
            Misuse("xrCreateAction after the action set was attached");
            return XR_ERROR_ACTIONSETS_ALREADY_ATTACHED;
        }
        if (info->actionType == XR_ACTION_TYPE_BOOLEAN_INPUT)
            *action = reinterpret_cast<XrAction>(&g_ButtonObject);
        else if (info->actionType == XR_ACTION_TYPE_FLOAT_INPUT)
        {
            if (g_FloatActionCount == 8)
                return XR_ERROR_LIMIT_REACHED;
            *action = reinterpret_cast<XrAction>(&g_FloatActions[g_FloatActionCount++]);
        }
        else
            return XR_ERROR_VALIDATION_FAILURE;
        return XR_SUCCESS;
    }

    XrResult XRAPI_CALL SuggestInteractionProfileBindings(XrInstance, const XrInteractionProfileSuggestedBinding* suggested)
    {
        if (g_ActionsAttached)
        {
            Misuse("xrSuggestInteractionProfileBindings after the action set was attached");
            return XR_ERROR_ACTIONSETS_ALREADY_ATTACHED;
        }
        for (uint32_t i = 0; i < suggested->countSuggestedBindings; i++)
        {
            const XrPath path = suggested->suggestedBindings[i].binding;
            if (path == XR_NULL_PATH || path > g_Paths.size() || g_Paths[path - 1].rfind("/user/hand/", 0) != 0)
            {
                Misuse("a suggested binding isn't one of the hands' inputs");
                continue;
            }
            const std::string& text = g_Paths[path - 1];
            for (Stick& stick : g_Sticks)
                if (text.rfind(stick.hand, 0) == 0 && text.size() > 2 && text.compare(text.size() - 2, 2, stick.axis) == 0)
                    stick.bound = suggested->suggestedBindings[i].action;
        }
        return XR_SUCCESS;
    }

    XrResult XRAPI_CALL AttachSessionActionSets(XrSession, const XrSessionActionSetsAttachInfo*)
    {
        if (g_ActionsAttached)
        {
            Misuse("xrAttachSessionActionSets twice");
            return XR_ERROR_ACTIONSETS_ALREADY_ATTACHED;
        }
        g_ActionsAttached = true;
        return XR_SUCCESS;
    }

    XrResult XRAPI_CALL SyncActions(XrSession, const XrActionsSyncInfo*)
    {
        if (!g_ActionsAttached)
        {
            Misuse("xrSyncActions without an attached action set");
            return XR_ERROR_ACTIONSET_NOT_ATTACHED;
        }
        g_ActionsSynced = true;
        g_ActionsActive = g_State == XR_SESSION_STATE_FOCUSED;
        bool down = false;
        float values[3] = {};
        const std::vector<int>* pushes[3] = { &g_Script.turns, &g_Script.steers, &g_Script.paces };
        if (g_ActionsActive)
        {
            for (int n : g_Script.presses)
                down = down || (g_FramesEnded >= n && g_FramesEnded < n + PRESS_FRAMES);
            for (int k = 0; k < 3; k++)
                for (int n : *pushes[k])
                    if (g_FramesEnded >= abs(n) && g_FramesEnded < abs(n) + TURN_FRAMES)
                        values[k] = n < 0 ? -1.0f : 1.0f;
        }
        g_ButtonChanged = down != g_ButtonDown;
        g_ButtonDown = down;
        for (int k = 0; k < 3; k++)
        {
            g_Sticks[k].changed = values[k] != g_Sticks[k].value;
            g_Sticks[k].value = values[k];
        }
        return g_ActionsActive ? XR_SUCCESS : XR_SESSION_NOT_FOCUSED;
    }

    XrResult XRAPI_CALL GetActionStateBoolean(XrSession, const XrActionStateGetInfo* info, XrActionStateBoolean* state)
    {
        if (!g_ActionsSynced)
            Misuse("xrGetActionStateBoolean before xrSyncActions");
        if (info->action != reinterpret_cast<XrAction>(&g_ButtonObject))
            return XR_ERROR_ACTION_TYPE_MISMATCH;
        state->isActive = g_ActionsActive ? XR_TRUE : XR_FALSE;
        state->currentState = g_ActionsActive && g_ButtonDown ? XR_TRUE : XR_FALSE;
        state->changedSinceLastSync = g_ActionsActive && g_ButtonChanged ? XR_TRUE : XR_FALSE;
        state->lastChangeTime = Now();
        return XR_SUCCESS;
    }

    XrResult XRAPI_CALL GetActionStateFloat(XrSession, const XrActionStateGetInfo* info, XrActionStateFloat* state)
    {
        if (!g_ActionsSynced)
            Misuse("xrGetActionStateFloat before xrSyncActions");
        const Stick* stick = nullptr;
        for (const Stick& s : g_Sticks)
            if (s.bound == info->action)
                stick = &s;
        if (!stick)
            return XR_ERROR_ACTION_TYPE_MISMATCH;
        state->isActive = g_ActionsActive ? XR_TRUE : XR_FALSE;
        state->currentState = g_ActionsActive ? stick->value : 0.0f;
        state->changedSinceLastSync = g_ActionsActive && stick->changed ? XR_TRUE : XR_FALSE;
        state->lastChangeTime = Now();
        return XR_SUCCESS;
    }

    XrResult XRAPI_CALL GetInstanceProcAddr(XrInstance instance, const char* name, PFN_xrVoidFunction* function);

    struct Entry
    {
        const char* name;
        PFN_xrVoidFunction function;
    };

#define STUB_ENTRY(name, fn) { name, reinterpret_cast<PFN_xrVoidFunction>(fn) }
    const Entry g_Entries[] = {
        STUB_ENTRY("xrGetInstanceProcAddr", GetInstanceProcAddr),
        STUB_ENTRY("xrEnumerateInstanceExtensionProperties", EnumerateInstanceExtensionProperties),
        STUB_ENTRY("xrCreateInstance", CreateInstance),
        STUB_ENTRY("xrDestroyInstance", DestroyInstance),
        STUB_ENTRY("xrResultToString", ResultToString),
        STUB_ENTRY("xrGetSystem", GetSystem),
        STUB_ENTRY("xrEnumerateViewConfigurationViews", EnumerateViewConfigurationViews),
        STUB_ENTRY("xrGetVulkanInstanceExtensionsKHR", GetVulkanExtensions),
        STUB_ENTRY("xrGetVulkanDeviceExtensionsKHR", GetVulkanExtensions),
        STUB_ENTRY("xrGetVulkanGraphicsRequirementsKHR", GetVulkanGraphicsRequirements),
        STUB_ENTRY("xrGetVulkanGraphicsDeviceKHR", GetVulkanGraphicsDevice),
        STUB_ENTRY("xrCreateSession", CreateSession),
        STUB_ENTRY("xrDestroySession", DestroySession),
        STUB_ENTRY("xrCreateReferenceSpace", CreateReferenceSpace),
        STUB_ENTRY("xrDestroySpace", DestroySpace),
        STUB_ENTRY("xrPollEvent", PollEvent),
        STUB_ENTRY("xrBeginSession", BeginSession),
        STUB_ENTRY("xrEndSession", EndSession),
        STUB_ENTRY("xrWaitFrame", WaitFrame),
        STUB_ENTRY("xrBeginFrame", BeginFrame),
        STUB_ENTRY("xrLocateViews", LocateViews),
        STUB_ENTRY("xrEnumerateSwapchainFormats", EnumerateSwapchainFormats),
        STUB_ENTRY("xrCreateSwapchain", CreateSwapchain),
        STUB_ENTRY("xrDestroySwapchain", DestroySwapchain),
        STUB_ENTRY("xrEnumerateSwapchainImages", EnumerateSwapchainImages),
        STUB_ENTRY("xrAcquireSwapchainImage", AcquireSwapchainImage),
        STUB_ENTRY("xrWaitSwapchainImage", WaitSwapchainImage),
        STUB_ENTRY("xrReleaseSwapchainImage", ReleaseSwapchainImage),
        STUB_ENTRY("xrEndFrame", EndFrame),
        STUB_ENTRY("xrStringToPath", StringToPath),
        STUB_ENTRY("xrCreateActionSet", CreateActionSet),
        STUB_ENTRY("xrDestroyActionSet", DestroyActionSet),
        STUB_ENTRY("xrCreateAction", CreateAction),
        STUB_ENTRY("xrSuggestInteractionProfileBindings", SuggestInteractionProfileBindings),
        STUB_ENTRY("xrAttachSessionActionSets", AttachSessionActionSets),
        STUB_ENTRY("xrSyncActions", SyncActions),
        STUB_ENTRY("xrGetActionStateBoolean", GetActionStateBoolean),
        STUB_ENTRY("xrGetActionStateFloat", GetActionStateFloat),
    };
#undef STUB_ENTRY

    XrResult XRAPI_CALL GetInstanceProcAddr(XrInstance, const char* name, PFN_xrVoidFunction* function)
    {
        for (const Entry& entry : g_Entries)
        {
            if (strcmp(entry.name, name) == 0)
            {
                *function = entry.function;
                return XR_SUCCESS;
            }
        }
        *function = nullptr;
        return XR_ERROR_FUNCTION_UNSUPPORTED;
    }
}

extern "C" STUB_EXPORT XrResult XRAPI_CALL xrNegotiateLoaderRuntimeInterface(const XrNegotiateLoaderInfo* loaderInfo,
    XrNegotiateRuntimeRequest* runtimeRequest)
{
    if (!loaderInfo || !runtimeRequest || loaderInfo->structType != XR_LOADER_INTERFACE_STRUCT_LOADER_INFO
        || runtimeRequest->structType != XR_LOADER_INTERFACE_STRUCT_RUNTIME_REQUEST
        || loaderInfo->minInterfaceVersion > XR_CURRENT_LOADER_RUNTIME_VERSION
        || loaderInfo->maxInterfaceVersion < XR_CURRENT_LOADER_RUNTIME_VERSION)
        return XR_ERROR_INITIALIZATION_FAILED;
    runtimeRequest->runtimeInterfaceVersion = XR_CURRENT_LOADER_RUNTIME_VERSION;
    runtimeRequest->runtimeApiVersion = XR_CURRENT_API_VERSION;
    runtimeRequest->getInstanceProcAddr = GetInstanceProcAddr;
    return XR_SUCCESS;
}
