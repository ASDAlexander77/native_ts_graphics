// OpenXR for nri_interop (core/nri/nri_interop.d.ts's Nri_Xr* functions): an immersive session on NRI's
// Vulkan device, for golden_line_nri_vr's -vr and openxr_nri.
//
// The Khronos loader (openxr_loader.dll, libopenxr_loader.so: OpenXR-SDK, Apache-2.0, built beside this
// library) is loaded at run time, so the examples that don't use OpenXR need nothing of it; every function
// comes through its xrGetInstanceProcAddr. The order is OpenXR's: Nri_XrCreateInstance (the instance and the
// headset's system, which say what Vulkan extensions they need) before the device, whose creation adds them
// (Nri_CreateDevice, through NriXr_VulkanExtensions), then Nri_XrCreateSession on the device's graphics queue,
// Nri_XrCreateSwapchain (both eyes in one 2-layer swapchain, its images wrapped as NRI textures), and each frame
// Nri_XrPollEvents, Nri_XrBeginFrame (wait, begin, locate the views), Nri_XrAcquireImage, rendering into it,
// Nri_XrReleaseImage, Nri_XrEndFrame; the controllers are read by Nri_XrSyncInput, once a frame. XR_KHR_vulkan_enable (version 1); a LOCAL reference space.
//
// The Vulkan binding asks the images to be in VK_IMAGE_LAYOUT_COLOR_ATTACHMENT_OPTIMAL when acquired and when
// released: NriTextureState.ColorAttachment on both sides of the frame's work.

#if defined(_WIN32)
#define NOMINMAX
#include <windows.h>
#define NRI_INTEROP_API __declspec(dllexport)
#else
#include <dlfcn.h>
#define NRI_INTEROP_API __attribute__((visibility("default")))
#endif

#include <vulkan/vulkan.h>

#if defined(__ANDROID__)
#include <android/native_activity.h>
#include <jni.h>
#define XR_USE_PLATFORM_ANDROID
#endif
#define XR_USE_GRAPHICS_API_VULKAN
#include <openxr/openxr.h>
#include <openxr/openxr_platform.h>

#include "NRI.h"
#include "Extensions/NRIRayTracing.h"
#include "Extensions/NRIWrapperVK.h"

#include <cmath>
#include <cstdio>
#include <cstring>
#include <string>
#include <vector>

#define GLFW_INCLUDE_NONE
#include "GLFW/glfw3.h" // (after vulkan.h: glfwCreateWindowSurface)

#include "nri_openxr.h"

namespace
{
    // What went wrong last (Nri_XrGetError), "OpenXR: ..." always.
    std::string g_XrError;

    void* g_Loader = nullptr;
    PFN_xrGetInstanceProcAddr g_GetProcAddr = nullptr;

    XrInstance g_Instance = XR_NULL_HANDLE;
    XrSystemId g_System = XR_NULL_SYSTEM_ID;
    XrSession g_Session = XR_NULL_HANDLE;
    XrSpace g_Space = XR_NULL_HANDLE;
    XrSwapchain g_Swapchain = XR_NULL_HANDLE;
    XrSessionState g_State = XR_SESSION_STATE_UNKNOWN;
    bool g_Running = false;
    bool g_ExitRequested = false;
    // The head's frame changed under the app (LOCAL recentred by the system, or a session begun): its recentre
    // should be made again on the next views (Nri_XrRecentreRequested).
    bool g_RecentreRequested = false;

    // The controllers (CreateInput): the place button, the turn stick (the right one) and the left stick's two axes
    // (steer: left to right, pace: back to forward), null without them.
    XrActionSet g_ActionSet = XR_NULL_HANDLE;
    XrAction g_PlaceAction = XR_NULL_HANDLE;
    // A stick's axis: its action, its position as of the last read, and whether it is held as g_PlaceHeld is.
    struct Axis
    {
        XrAction action = XR_NULL_HANDLE;
        float value = 0.0f;
        bool held = true;
    };
    Axis g_Turn;
    Axis g_Steer;
    Axis g_Pace;
    // A controller gave the left stick at the last read.
    bool g_InputActive = false;
    // A stick is let go under this much travel (0..1).
    const float STICK_LET_GO = 0.3f;
    // The button is down, as of the last read. It and the sticks (Axis::held) hold from the start and while the session isn't
    // focused, so that what is held when the focus comes back does nothing until it is let go.
    bool g_PlaceHeld = true;

    // the views' recommended size, the swapchain's size and format
    uint32_t g_RecommendedWidth = 0;
    uint32_t g_RecommendedHeight = 0;
    uint32_t g_MaxWidth = 0;
    uint32_t g_MaxHeight = 0;
    uint32_t g_Width = 0;
    uint32_t g_Height = 0;
    nri::Format g_Format = nri::Format::UNKNOWN;
    std::vector<nri::Texture*> g_Textures;

    // the frame: begun (xrBeginFrame called), its display time, its views
    bool g_FrameBegun = false;
    XrTime g_DisplayTime = 0;
    // from the frame before's display time to this one's, seconds
    double g_FrameSeconds = 0.0;
    XrView g_Views[2] = { { XR_TYPE_VIEW }, { XR_TYPE_VIEW } };
    bool g_ViewsValid = false;

    // the Vulkan extensions the runtime asks for (space-separated lists split), kept for NRI's device creation
    std::vector<std::string> g_InstanceExtensions;
    std::vector<std::string> g_DeviceExtensions;
    std::vector<const char*> g_InstanceExtensionPointers;
    std::vector<const char*> g_DeviceExtensionPointers;

    nri::CoreInterface g_Core = {};
    nri::Device* g_Device = nullptr;

    template <typename F>
    F Proc(const char* name)
    {
        PFN_xrVoidFunction function = nullptr;
        if (!g_GetProcAddr || XR_FAILED(g_GetProcAddr(g_Instance, name, &function)))
            return nullptr;
        return reinterpret_cast<F>(function);
    }

    std::string ResultString(XrResult result)
    {
        // (the runtime names them once there's an instance; before, the ones that can come first)
        if (g_Instance != XR_NULL_HANDLE)
        {
            char text[XR_MAX_RESULT_STRING_SIZE] = {};
            auto toString = Proc<PFN_xrResultToString>("xrResultToString");
            if (toString && XR_SUCCEEDED(toString(g_Instance, result, text)))
                return text;
        }
        switch (result)
        {
        case XR_ERROR_RUNTIME_UNAVAILABLE: return "XR_ERROR_RUNTIME_UNAVAILABLE";
        case XR_ERROR_RUNTIME_FAILURE: return "XR_ERROR_RUNTIME_FAILURE";
        case XR_ERROR_INITIALIZATION_FAILED: return "XR_ERROR_INITIALIZATION_FAILED";
        case XR_ERROR_API_VERSION_UNSUPPORTED: return "XR_ERROR_API_VERSION_UNSUPPORTED";
        case XR_ERROR_EXTENSION_NOT_PRESENT: return "XR_ERROR_EXTENSION_NOT_PRESENT";
        default: return std::to_string((int)result);
        }
    }

    bool Fail(const std::string& what, XrResult result)
    {
        g_XrError = "OpenXR: " + what + " (" + ResultString(result) + ")";
        return false;
    }

    std::vector<std::string> SplitSpaces(const std::string& text)
    {
        std::vector<std::string> out;
        size_t start = 0;
        while (start < text.size())
        {
            size_t end = text.find(' ', start);
            if (end == std::string::npos)
                end = text.size();
            if (end > start)
                out.push_back(text.substr(start, end - start));
            start = end + 1;
        }
        return out;
    }

    bool LoadLoader()
    {
        if (g_GetProcAddr)
            return true;
#if defined(_WIN32)
        HMODULE module = LoadLibraryA("openxr_loader.dll");
        if (module)
            g_GetProcAddr = (PFN_xrGetInstanceProcAddr)(void*)GetProcAddress(module, "xrGetInstanceProcAddr");
        g_Loader = module;
#else
        void* module = dlopen("libopenxr_loader.so", RTLD_NOW | RTLD_LOCAL);
        if (module)
            g_GetProcAddr = (PFN_xrGetInstanceProcAddr)dlsym(module, "xrGetInstanceProcAddr");
        g_Loader = module;
#endif
        return g_GetProcAddr != nullptr;
    }

    PFN_vkGetInstanceProcAddr VulkanLoader()
    {
#if defined(_WIN32)
        HMODULE module = LoadLibraryA("vulkan-1.dll");
        return module ? (PFN_vkGetInstanceProcAddr)(void*)GetProcAddress(module, "vkGetInstanceProcAddr") : nullptr;
#else
        void* module = dlopen("libvulkan.so.1", RTLD_NOW | RTLD_LOCAL);
        return module ? (PFN_vkGetInstanceProcAddr)dlsym(module, "vkGetInstanceProcAddr") : nullptr;
#endif
    }

    // The GPU's name, through the instance it is of.
    std::string GpuName(VkInstance instance, VkPhysicalDevice device)
    {
        PFN_vkGetInstanceProcAddr loader = VulkanLoader();
        auto get = loader ? (PFN_vkGetPhysicalDeviceProperties)loader(instance, "vkGetPhysicalDeviceProperties") : nullptr;
        if (!get || device == VK_NULL_HANDLE)
            return "an unknown GPU";
        VkPhysicalDeviceProperties properties = {};
        get(device, &properties);
        return properties.deviceName;
    }

    // The runtime's Vulkan requirements (which it wants asked for first), then the headset's GPU in instance.
    XrResult HeadsetGpu(VkInstance instance, VkPhysicalDevice* device)
    {
        XrGraphicsRequirementsVulkanKHR requirements = { XR_TYPE_GRAPHICS_REQUIREMENTS_VULKAN_KHR };
        auto getRequirements = Proc<PFN_xrGetVulkanGraphicsRequirementsKHR>("xrGetVulkanGraphicsRequirementsKHR");
        auto getDevice = Proc<PFN_xrGetVulkanGraphicsDeviceKHR>("xrGetVulkanGraphicsDeviceKHR");
        if (!getRequirements || !getDevice)
            return XR_ERROR_FUNCTION_UNSUPPORTED;
        const XrResult result = getRequirements(g_Instance, g_System, &requirements);
        return XR_FAILED(result) ? result : getDevice(g_Instance, g_System, instance, device);
    }

    // The views' state of the last xrLocateViews: both poses known.
    bool ViewsLocated(const XrViewState& state)
    {
        return (state.viewStateFlags & XR_VIEW_STATE_POSITION_VALID_BIT) && (state.viewStateFlags & XR_VIEW_STATE_ORIENTATION_VALID_BIT);
    }

    // ---- the controllers
    XrAction CreateAction(const char* name, const char* localized, XrActionType type, XrResult& result)
    {
        XrActionCreateInfo info = { XR_TYPE_ACTION_CREATE_INFO };
        strncpy(info.actionName, name, XR_MAX_ACTION_NAME_SIZE - 1);
        strncpy(info.localizedActionName, localized, XR_MAX_LOCALIZED_ACTION_NAME_SIZE - 1);
        info.actionType = type;
        XrAction action = XR_NULL_HANDLE;
        result = Proc<PFN_xrCreateAction>("xrCreateAction")(g_ActionSet, &info, &action);
        return XR_SUCCEEDED(result) ? action : XR_NULL_HANDLE;
    }

    // Reads a stick's axis (after a sync); whether a controller gives it.
    bool ReadAxis(Axis& axis)
    {
        axis.value = 0.0f;
        XrActionStateGetInfo get = { XR_TYPE_ACTION_STATE_GET_INFO };
        get.action = axis.action;
        XrActionStateFloat state = { XR_TYPE_ACTION_STATE_FLOAT };
        if (XR_FAILED(Proc<PFN_xrGetActionStateFloat>("xrGetActionStateFloat")(g_Session, &get, &state)) || !state.isActive)
            return false;
        axis.held = axis.held && fabsf(state.currentState) > STICK_LET_GO;
        axis.value = axis.held ? 0.0f : state.currentState;
        return true;
    }

    void DestroyInput()
    {
        if (g_ActionSet != XR_NULL_HANDLE)
            Proc<PFN_xrDestroyActionSet>("xrDestroyActionSet")(g_ActionSet);
        g_ActionSet = XR_NULL_HANDLE;
        g_PlaceAction = XR_NULL_HANDLE;
        g_Turn = g_Steer = g_Pace = Axis();
        g_InputActive = false;
    }

    // The action set of the ride, its actions bound for the controllers known here (the runtime maps others
    // onto them, and lets the player bind them otherwise), attached to the session.
    XrResult CreateInput()
    {
        auto createSet = Proc<PFN_xrCreateActionSet>("xrCreateActionSet");
        auto toPath = Proc<PFN_xrStringToPath>("xrStringToPath");
        auto suggest = Proc<PFN_xrSuggestInteractionProfileBindings>("xrSuggestInteractionProfileBindings");
        auto attach = Proc<PFN_xrAttachSessionActionSets>("xrAttachSessionActionSets");
        if (!createSet || !toPath || !suggest || !attach || !Proc<PFN_xrCreateAction>("xrCreateAction")
            || !Proc<PFN_xrDestroyActionSet>("xrDestroyActionSet") || !Proc<PFN_xrSyncActions>("xrSyncActions")
            || !Proc<PFN_xrGetActionStateBoolean>("xrGetActionStateBoolean") || !Proc<PFN_xrGetActionStateFloat>("xrGetActionStateFloat"))
            return XR_ERROR_FUNCTION_UNSUPPORTED;
        XrActionSetCreateInfo set = { XR_TYPE_ACTION_SET_CREATE_INFO };
        strncpy(set.actionSetName, "ride", XR_MAX_ACTION_SET_NAME_SIZE - 1);
        strncpy(set.localizedActionSetName, "The ride", XR_MAX_LOCALIZED_ACTION_SET_NAME_SIZE - 1);
        XrResult result = createSet(g_Instance, &set, &g_ActionSet);
        if (XR_FAILED(result))
        {
            g_ActionSet = XR_NULL_HANDLE;
            return result;
        }
        g_PlaceAction = CreateAction("change_place", "Change place", XR_ACTION_TYPE_BOOLEAN_INPUT, result);
        if (XR_FAILED(result))
            return result;
        g_Turn.action = CreateAction("turn", "Turn", XR_ACTION_TYPE_FLOAT_INPUT, result);
        if (XR_FAILED(result))
            return result;
        g_Steer.action = CreateAction("steer", "Steer", XR_ACTION_TYPE_FLOAT_INPUT, result);
        if (XR_FAILED(result))
            return result;
        g_Pace.action = CreateAction("pace", "Faster, slower", XR_ACTION_TYPE_FLOAT_INPUT, result);
        if (XR_FAILED(result))
            return result;

        // (place and turn: the right hand's inputs; steer and pace: the left's)
        struct Profile
        {
            const char* profile;
            const char* place;
            const char* turn;
            const char* steer;
            const char* pace;
        };
        const Profile profiles[] = {
            { "/interaction_profiles/oculus/touch_controller", "a/click", "thumbstick/x", "thumbstick/x", "thumbstick/y" },
            { "/interaction_profiles/valve/index_controller", "a/click", "thumbstick/x", "thumbstick/x", "thumbstick/y" },
            { "/interaction_profiles/htc/vive_controller", "menu/click", "trackpad/x", "trackpad/x", "trackpad/y" },
            { "/interaction_profiles/khr/simple_controller", "select/click", nullptr, nullptr, nullptr },
        };
        bool any = false;
        for (const Profile& profile : profiles)
        {
            const struct
            {
                XrAction action;
                const char* hand;
                const char* input;
            } inputs[] = {
                { g_PlaceAction, "/user/hand/right/input/", profile.place },
                { g_Turn.action, "/user/hand/right/input/", profile.turn },
                { g_Steer.action, "/user/hand/left/input/", profile.steer },
                { g_Pace.action, "/user/hand/left/input/", profile.pace },
            };
            XrActionSuggestedBinding bindings[4] = {};
            uint32_t count = 0;
            for (const auto& input : inputs)
            {
                if (!input.input)
                    continue;
                bindings[count].action = input.action;
                if (XR_SUCCEEDED(toPath(g_Instance, (std::string(input.hand) + input.input).c_str(), &bindings[count].binding)))
                    count++;
            }
            XrInteractionProfileSuggestedBinding suggested = { XR_TYPE_INTERACTION_PROFILE_SUGGESTED_BINDING };
            suggested.countSuggestedBindings = count;
            suggested.suggestedBindings = bindings;
            XrResult suggestedResult = toPath(g_Instance, profile.profile, &suggested.interactionProfile);
            if (XR_SUCCEEDED(suggestedResult))
                suggestedResult = suggest(g_Instance, &suggested);
            if (XR_SUCCEEDED(suggestedResult))
                any = true;
            else
                result = suggestedResult;
        }
        if (!any)
            return result;
        XrSessionActionSetsAttachInfo info = { XR_TYPE_SESSION_ACTION_SETS_ATTACH_INFO };
        info.countActionSets = 1;
        info.actionSets = &g_ActionSet;
        return attach(g_Session, &info);
    }

    void DestroySwapchain()
    {
        for (nri::Texture* texture : g_Textures)
            if (texture && g_Core.DestroyTexture)
                g_Core.DestroyTexture(texture);
        g_Textures.clear();
        if (g_Swapchain != XR_NULL_HANDLE)
        {
            if (auto destroy = Proc<PFN_xrDestroySwapchain>("xrDestroySwapchain"))
                destroy(g_Swapchain);
            g_Swapchain = XR_NULL_HANDLE;
        }
    }
}

#if defined(__ANDROID__)
// nri_interop.cpp: the activity the app runs in (null between two).
ANativeActivity* NriInterop_AndroidActivity();
#endif

// The Vulkan extensions the OpenXR runtime needs, for Nri_CreateDevice (empty without Nri_XrCreateInstance).
void NriXr_VulkanExtensions(const char* const** instance, uint32_t* instanceNum, const char* const** device, uint32_t* deviceNum)
{
    *instance = g_InstanceExtensionPointers.empty() ? nullptr : g_InstanceExtensionPointers.data();
    *instanceNum = (uint32_t)g_InstanceExtensionPointers.size();
    *device = g_DeviceExtensionPointers.empty() ? nullptr : g_DeviceExtensionPointers.data();
    *deviceNum = (uint32_t)g_DeviceExtensionPointers.size();
}

// (nri_openxr.h) On an instance of its own, gone again before the device's is made.
bool NriXr_WantedAdapter(nri::Uid_t* uid)
{
#if defined(__ANDROID__)
    return false; // (one GPU)
#else
    if (g_Instance == XR_NULL_HANDLE || g_System == XR_NULL_SYSTEM_ID)
        return false;
    PFN_vkGetInstanceProcAddr loader = VulkanLoader();
    auto createInstance = loader ? (PFN_vkCreateInstance)loader(VK_NULL_HANDLE, "vkCreateInstance") : nullptr;
    if (!createInstance)
        return false;
    VkApplicationInfo application = { VK_STRUCTURE_TYPE_APPLICATION_INFO };
    application.apiVersion = VK_API_VERSION_1_1;
    VkInstanceCreateInfo create = { VK_STRUCTURE_TYPE_INSTANCE_CREATE_INFO };
    create.pApplicationInfo = &application;
    create.enabledExtensionCount = (uint32_t)g_InstanceExtensionPointers.size();
    create.ppEnabledExtensionNames = g_InstanceExtensionPointers.data();
    VkInstance instance = VK_NULL_HANDLE;
    const VkResult created = createInstance(&create, nullptr, &instance);
    if (created != VK_SUCCESS)
    {
        printf("OpenXR: the headset's GPU isn't known yet (vkCreateInstance %d)\n", (int)created);
        return false;
    }
    VkPhysicalDevice device = VK_NULL_HANDLE;
    const XrResult result = HeadsetGpu(instance, &device);
    auto getProperties = (PFN_vkGetPhysicalDeviceProperties2)loader(instance, "vkGetPhysicalDeviceProperties2");
    const bool known = XR_SUCCEEDED(result) && device != VK_NULL_HANDLE && getProperties;
    if (known)
    {
        VkPhysicalDeviceIDProperties id = { VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_ID_PROPERTIES };
        VkPhysicalDeviceProperties2 properties = { VK_STRUCTURE_TYPE_PHYSICAL_DEVICE_PROPERTIES_2 };
        properties.pNext = &id;
        getProperties(device, &properties);
        // (NRI's ConstructUid)
        *uid = {};
        if (id.deviceLUIDValid)
            memcpy(&uid->low, id.deviceLUID, sizeof(uid->low));
        else
        {
            memcpy(&uid->low, id.deviceUUID, sizeof(uid->low));
            memcpy(&uid->high, id.deviceUUID + sizeof(uid->low), sizeof(uid->high));
        }
        printf("OpenXR: the headset is on %s\n", properties.properties.deviceName);
    }
    else
        printf("OpenXR: the headset's GPU isn't known yet (%s)\n", ResultString(result).c_str());
    if (auto destroy = (PFN_vkDestroyInstance)loader(instance, "vkDestroyInstance"))
        destroy(instance, nullptr);
    return known;
#endif
}

// (nri_openxr.h) On a surface of its own, gone again before NRI's.
bool NriXr_PresentsUnsynced(nri::Device* device, GLFWwindow* window)
{
    nri::WrapperVKInterface wrapper = {};
    nri::CoreInterface core = {};
    PFN_vkGetInstanceProcAddr loader = VulkanLoader();
    if (!loader || nri::nriGetInterface(*device, NRI_INTERFACE(nri::WrapperVKInterface), &wrapper) != nri::Result::SUCCESS
        || nri::nriGetInterface(*device, NRI_INTERFACE(nri::CoreInterface), &core) != nri::Result::SUCCESS)
        return false;
    VkInstance instance = (VkInstance)wrapper.GetInstanceVK(*device);
    VkPhysicalDevice physicalDevice = (VkPhysicalDevice)wrapper.GetPhysicalDeviceVK(*device);
    auto getModes = (PFN_vkGetPhysicalDeviceSurfacePresentModesKHR)loader(instance, "vkGetPhysicalDeviceSurfacePresentModesKHR");
    auto destroySurface = (PFN_vkDestroySurfaceKHR)loader(instance, "vkDestroySurfaceKHR");
    VkSurfaceKHR surface = VK_NULL_HANDLE;
    if (!getModes || !destroySurface || glfwCreateWindowSurface(instance, window, nullptr, &surface) != VK_SUCCESS)
        return false;
    VkPresentModeKHR modes[16] = {};
    uint32_t count = 16;
    const VkResult result = getModes(physicalDevice, surface, &count, modes);
    destroySurface(instance, surface, nullptr);
    bool unsynced = false;
    for (uint32_t i = 0; result >= 0 && i < count; i++)
        unsynced = unsynced || modes[i] == VK_PRESENT_MODE_IMMEDIATE_KHR;
    return unsynced;
}

extern "C"
{
    // The loader, the instance and the headset's system: 0, or 1 no loader, 2 no runtime, 3 no headset, 4 the
    // runtime has no XR_KHR_vulkan_enable (Nri_XrGetError says which, and why).
    NRI_INTEROP_API int Nri_XrCreateInstance(const char* appName)
    {
        g_XrError.clear();
        if (!LoadLoader())
        {
            g_XrError = "OpenXR: no loader (openxr_loader)";
            return 1;
        }
#if defined(__ANDROID__)
        ANativeActivity* activity = NriInterop_AndroidActivity();
        if (!activity)
        {
            g_XrError = "OpenXR: no activity";
            return 2;
        }
        if (auto initialize = Proc<PFN_xrInitializeLoaderKHR>("xrInitializeLoaderKHR"))
        {
            XrLoaderInitInfoAndroidKHR info = { XR_TYPE_LOADER_INIT_INFO_ANDROID_KHR };
            info.applicationVM = activity->vm;
            info.applicationContext = activity->clazz;
            initialize((const XrLoaderInitInfoBaseHeaderKHR*)&info);
        }
#endif
        auto enumerate = Proc<PFN_xrEnumerateInstanceExtensionProperties>("xrEnumerateInstanceExtensionProperties");
        uint32_t count = 0;
        XrResult result = enumerate ? enumerate(nullptr, 0, &count, nullptr) : XR_ERROR_RUNTIME_UNAVAILABLE;
        if (XR_FAILED(result))
        {
            Fail("no runtime", result);
            return 2;
        }
        std::vector<XrExtensionProperties> extensions(count, { XR_TYPE_EXTENSION_PROPERTIES });
        enumerate(nullptr, count, &count, extensions.data());
        bool vulkan = false;
        for (const XrExtensionProperties& extension : extensions)
            vulkan = vulkan || strcmp(extension.extensionName, XR_KHR_VULKAN_ENABLE_EXTENSION_NAME) == 0;
        if (!vulkan)
        {
            g_XrError = "OpenXR: the runtime has no " XR_KHR_VULKAN_ENABLE_EXTENSION_NAME;
            return 4;
        }

        std::vector<const char*> enabled = { XR_KHR_VULKAN_ENABLE_EXTENSION_NAME };
        XrInstanceCreateInfo create = { XR_TYPE_INSTANCE_CREATE_INFO };
#if defined(__ANDROID__)
        enabled.push_back(XR_KHR_ANDROID_CREATE_INSTANCE_EXTENSION_NAME);
        XrInstanceCreateInfoAndroidKHR android = { XR_TYPE_INSTANCE_CREATE_INFO_ANDROID_KHR };
        android.applicationVM = activity->vm;
        android.applicationActivity = activity->clazz;
        create.next = &android;
#endif
        strncpy(create.applicationInfo.applicationName, appName ? appName : "native_ts_graphics", XR_MAX_APPLICATION_NAME_SIZE - 1);
        strncpy(create.applicationInfo.engineName, "native_ts_graphics", XR_MAX_ENGINE_NAME_SIZE - 1);
        create.applicationInfo.apiVersion = XR_API_VERSION_1_0;
        create.enabledExtensionCount = (uint32_t)enabled.size();
        create.enabledExtensionNames = enabled.data();
        auto createInstance = Proc<PFN_xrCreateInstance>("xrCreateInstance");
        result = createInstance ? createInstance(&create, &g_Instance) : XR_ERROR_RUNTIME_UNAVAILABLE;
        if (XR_FAILED(result))
        {
            g_Instance = XR_NULL_HANDLE;
            Fail("no runtime", result);
            return 2;
        }

        XrSystemGetInfo system = { XR_TYPE_SYSTEM_GET_INFO };
        system.formFactor = XR_FORM_FACTOR_HEAD_MOUNTED_DISPLAY;
        result = Proc<PFN_xrGetSystem>("xrGetSystem")(g_Instance, &system, &g_System);
        if (XR_FAILED(result))
        {
            Fail("no headset", result);
            return 3;
        }

        // the views' recommended size (the primary stereo configuration: two views)
        auto enumerateViews = Proc<PFN_xrEnumerateViewConfigurationViews>("xrEnumerateViewConfigurationViews");
        XrViewConfigurationView views[2] = { { XR_TYPE_VIEW_CONFIGURATION_VIEW }, { XR_TYPE_VIEW_CONFIGURATION_VIEW } };
        uint32_t viewCount = 0;
        result = enumerateViews(g_Instance, g_System, XR_VIEW_CONFIGURATION_TYPE_PRIMARY_STEREO, 2, &viewCount, views);
        if (XR_FAILED(result) || viewCount != 2)
        {
            Fail("no stereo views", result);
            return 3;
        }
        g_RecommendedWidth = views[0].recommendedImageRectWidth;
        g_RecommendedHeight = views[0].recommendedImageRectHeight;
        g_MaxWidth = views[0].maxImageRectWidth;
        g_MaxHeight = views[0].maxImageRectHeight;

        // the Vulkan extensions it needs, for the device
        for (int k = 0; k < 2; k++)
        {
            auto get = k == 0 ? Proc<PFN_xrGetVulkanInstanceExtensionsKHR>("xrGetVulkanInstanceExtensionsKHR")
                              : Proc<PFN_xrGetVulkanInstanceExtensionsKHR>("xrGetVulkanDeviceExtensionsKHR");
            uint32_t size = 0;
            result = get(g_Instance, g_System, 0, &size, nullptr);
            std::string text(size, '\0');
            if (XR_SUCCEEDED(result) && size > 0)
                result = get(g_Instance, g_System, size, &size, text.data());
            if (XR_FAILED(result))
        {
                Fail("no Vulkan extension list", result);
                return 4;
            }
            text.resize(strlen(text.c_str()));
            (k == 0 ? g_InstanceExtensions : g_DeviceExtensions) = SplitSpaces(text);
            printf("OpenXR: the runtime's Vulkan %s extensions: %s\n", k == 0 ? "instance" : "device", text.empty() ? "(none)" : text.c_str());
        }
        g_InstanceExtensionPointers.clear();
        for (const std::string& name : g_InstanceExtensions)
            g_InstanceExtensionPointers.push_back(name.c_str());
        g_DeviceExtensionPointers.clear();
        for (const std::string& name : g_DeviceExtensions)
            g_DeviceExtensionPointers.push_back(name.c_str());
        return 0;
    }

    // What went wrong last ("OpenXR: ...").
    NRI_INTEROP_API const char* Nri_XrGetError()
    {
        return g_XrError.c_str();
    }

    // The views' recommended size (pixels), after Nri_XrCreateInstance.
    NRI_INTEROP_API int Nri_XrRecommendedWidth()
    {
        return (int)g_RecommendedWidth;
    }

    NRI_INTEROP_API int Nri_XrRecommendedHeight()
    {
        return (int)g_RecommendedHeight;
    }

    // The largest image the runtime takes for a view (pixels), after Nri_XrCreateInstance.
    NRI_INTEROP_API int Nri_XrMaxWidth()
    {
        return (int)g_MaxWidth;
    }

    NRI_INTEROP_API int Nri_XrMaxHeight()
    {
        return (int)g_MaxHeight;
    }

    // The session on the device (made after Nri_XrCreateInstance, with its extensions) and its graphics queue,
    // and a LOCAL reference space: 1, or 0 (Nri_XrGetError).
    NRI_INTEROP_API int Nri_XrCreateSession(nri::Device* device, nri::Queue* queue)
    {
        if (g_Instance == XR_NULL_HANDLE || !device || !queue)
        {
            g_XrError = "OpenXR: no instance or device";
            return 0;
        }
        nri::WrapperVKInterface wrapper = {};
        if (nri::nriGetInterface(*device, NRI_INTERFACE(nri::WrapperVKInterface), &wrapper) != nri::Result::SUCCESS
            || nri::nriGetInterface(*device, NRI_INTERFACE(nri::CoreInterface), &g_Core) != nri::Result::SUCCESS)
        {
            g_XrError = "OpenXR: the device isn't Vulkan";
            return 0;
        }
        g_Device = device;
        VkInstance vkInstance = (VkInstance)wrapper.GetInstanceVK(*device);
        VkPhysicalDevice vkPhysicalDevice = (VkPhysicalDevice)wrapper.GetPhysicalDeviceVK(*device);
        VkDevice vkDevice = (VkDevice)g_Core.GetDeviceNativeObject(device);

        // the headset's GPU must be the device's (asked for on this instance too, as the extension wants)
        VkPhysicalDevice wanted = VK_NULL_HANDLE;
        XrResult result = HeadsetGpu(vkInstance, &wanted);
        if (XR_FAILED(result))
        {
            Fail("no Vulkan device", result);
            return 0;
        }
        if (wanted != vkPhysicalDevice)
        {
            g_XrError = "OpenXR: the headset wants " + GpuName(vkInstance, wanted) + ", not the device's "
                + GpuName(vkInstance, vkPhysicalDevice);
            return 0;
        }

        XrGraphicsBindingVulkanKHR binding = { XR_TYPE_GRAPHICS_BINDING_VULKAN_KHR };
        binding.instance = vkInstance;
        binding.physicalDevice = vkPhysicalDevice;
        binding.device = vkDevice;
        binding.queueFamilyIndex = wrapper.GetQueueFamilyIndexVK(*queue);
        binding.queueIndex = 0;
        XrSessionCreateInfo create = { XR_TYPE_SESSION_CREATE_INFO };
        create.next = &binding;
        create.systemId = g_System;
        result = Proc<PFN_xrCreateSession>("xrCreateSession")(g_Instance, &create, &g_Session);
        if (XR_FAILED(result))
        {
            g_Session = XR_NULL_HANDLE;
            Fail("no session", result);
            return 0;
        }
        XrReferenceSpaceCreateInfo space = { XR_TYPE_REFERENCE_SPACE_CREATE_INFO };
        space.referenceSpaceType = XR_REFERENCE_SPACE_TYPE_LOCAL;
        space.poseInReferenceSpace.orientation.w = 1.0f;
        result = Proc<PFN_xrCreateReferenceSpace>("xrCreateReferenceSpace")(g_Session, &space, &g_Space);
        if (XR_FAILED(result))
        {
            Fail("no LOCAL space", result);
            return 0;
        }
        // the controllers: the session goes on without them
        result = CreateInput();
        if (XR_FAILED(result))
        {
            printf("OpenXR: no controller input (%s)\n", ResultString(result).c_str());
            DestroyInput();
        }
        return 1;
    }

    // Both eyes' swapchain: width x height, 2 layers (layer 0 the left eye), the first format offered of
    // RGBA8_SRGB and BGRA8_SRGB: the number of its images, or 0 (Nri_XrGetError).
    NRI_INTEROP_API int Nri_XrCreateSwapchain(int width, int height)
    {
        if (g_Session == XR_NULL_HANDLE)
        {
            g_XrError = "OpenXR: no session";
            return 0;
        }
        DestroySwapchain();
        auto enumerateFormats = Proc<PFN_xrEnumerateSwapchainFormats>("xrEnumerateSwapchainFormats");
        uint32_t count = 0;
        enumerateFormats(g_Session, 0, &count, nullptr);
        std::vector<int64_t> formats(count);
        enumerateFormats(g_Session, count, &count, formats.data());
        int64_t chosen = 0;
        for (int64_t wanted : { (int64_t)VK_FORMAT_R8G8B8A8_SRGB, (int64_t)VK_FORMAT_B8G8R8A8_SRGB })
        {
            for (int64_t format : formats)
                if (format == wanted && chosen == 0)
                    chosen = format;
        }
        if (chosen == 0)
        {
            g_XrError = "OpenXR: the runtime offers no RGBA8/BGRA8 sRGB swapchain";
            return 0;
        }
        XrSwapchainCreateInfo create = { XR_TYPE_SWAPCHAIN_CREATE_INFO };
        create.usageFlags = XR_SWAPCHAIN_USAGE_COLOR_ATTACHMENT_BIT | XR_SWAPCHAIN_USAGE_SAMPLED_BIT | XR_SWAPCHAIN_USAGE_TRANSFER_SRC_BIT;
        create.format = chosen;
        create.sampleCount = 1;
        create.width = (uint32_t)width;
        create.height = (uint32_t)height;
        create.faceCount = 1;
        create.arraySize = 2;
        create.mipCount = 1;
        XrResult result = Proc<PFN_xrCreateSwapchain>("xrCreateSwapchain")(g_Session, &create, &g_Swapchain);
        if (XR_FAILED(result))
        {
            g_Swapchain = XR_NULL_HANDLE;
            Fail("no swapchain", result);
            return 0;
        }
        auto enumerateImages = Proc<PFN_xrEnumerateSwapchainImages>("xrEnumerateSwapchainImages");
        uint32_t imageCount = 0;
        enumerateImages(g_Swapchain, 0, &imageCount, nullptr);
        std::vector<XrSwapchainImageVulkanKHR> images(imageCount, { XR_TYPE_SWAPCHAIN_IMAGE_VULKAN_KHR });
        enumerateImages(g_Swapchain, imageCount, &imageCount, (XrSwapchainImageBaseHeader*)images.data());

        nri::WrapperVKInterface wrapper = {};
        nri::nriGetInterface(*g_Device, NRI_INTERFACE(nri::WrapperVKInterface), &wrapper);
        for (const XrSwapchainImageVulkanKHR& image : images)
        {
            nri::TextureVKDesc desc = {};
            desc.vkImage = (VKNonDispatchableHandle)image.image;
            desc.vkFormat = (VKEnum)chosen;
            desc.vkImageType = VK_IMAGE_TYPE_2D;
            desc.width = (nri::Dim_t)width;
            desc.height = (nri::Dim_t)height;
            desc.depth = 1;
            desc.mipNum = 1;
            desc.layerNum = 2;
            desc.sampleNum = 1;
            nri::Texture* texture = nullptr;
            if (wrapper.CreateTextureVK(*g_Device, desc, texture) != nri::Result::SUCCESS)
            {
                g_XrError = "OpenXR: cannot wrap a swapchain image";
                DestroySwapchain();
                return 0;
            }
            g_Textures.push_back(texture);
        }
        g_Width = (uint32_t)width;
        g_Height = (uint32_t)height;
        g_Format = chosen == VK_FORMAT_R8G8B8A8_SRGB ? nri::Format::RGBA8_SRGB : nri::Format::BGRA8_SRGB;
        return (int)g_Textures.size();
    }

    // The swapchain's format (NriFormat).
    NRI_INTEROP_API int Nri_XrSwapchainFormat()
    {
        return (int)g_Format;
    }

    // Swapchain image `index` as an NRI texture (2 layers; owned here: never destroyed by the caller).
    NRI_INTEROP_API nri::Texture* Nri_XrSwapchainTexture(int index)
    {
        return index >= 0 && index < (int)g_Textures.size() ? g_Textures[index] : nullptr;
    }

    // The session's events: begins it when the runtime is ready, ends it when it stops, and notes when the app
    // should exit (Nri_XrExitRequested). Returns the session's state (XrSessionState: 5 FOCUSED, 4 VISIBLE, ...).
    NRI_INTEROP_API int Nri_XrPollEvents()
    {
        if (g_Instance == XR_NULL_HANDLE)
            return 0;
        auto poll = Proc<PFN_xrPollEvent>("xrPollEvent");
        XrEventDataBuffer event = { XR_TYPE_EVENT_DATA_BUFFER };
        while (poll(g_Instance, &event) == XR_SUCCESS)
        {
            if (event.type == XR_TYPE_EVENT_DATA_SESSION_STATE_CHANGED)
            {
                const auto& changed = *reinterpret_cast<const XrEventDataSessionStateChanged*>(&event);
                g_State = changed.state;
                if (g_State == XR_SESSION_STATE_READY && g_Session != XR_NULL_HANDLE)
                {
                    XrSessionBeginInfo begin = { XR_TYPE_SESSION_BEGIN_INFO };
                    begin.primaryViewConfigurationType = XR_VIEW_CONFIGURATION_TYPE_PRIMARY_STEREO;
                    XrResult result = Proc<PFN_xrBeginSession>("xrBeginSession")(g_Session, &begin);
                    g_Running = XR_SUCCEEDED(result);
                    if (!g_Running)
                    {
                        Fail("cannot begin the session", result);
                        fprintf(stderr, "%s\n", g_XrError.c_str());
                    }
                    else
                        g_RecentreRequested = true;
                }
                else if (g_State == XR_SESSION_STATE_STOPPING && g_Session != XR_NULL_HANDLE)
                {
                    Proc<PFN_xrEndSession>("xrEndSession")(g_Session);
                    g_Running = false;
                }
                else if (g_State == XR_SESSION_STATE_EXITING || g_State == XR_SESSION_STATE_LOSS_PENDING)
                {
                    g_Running = false;
                    g_ExitRequested = true;
                }
            }
            else if (event.type == XR_TYPE_EVENT_DATA_REFERENCE_SPACE_CHANGE_PENDING)
            {
                const auto& change = *reinterpret_cast<const XrEventDataReferenceSpaceChangePending*>(&event);
                if (change.referenceSpaceType == XR_REFERENCE_SPACE_TYPE_LOCAL)
                    g_RecentreRequested = true;
            }
            else if (event.type == XR_TYPE_EVENT_DATA_INSTANCE_LOSS_PENDING)
            {
                g_Running = false;
                g_ExitRequested = true;
            }
            event = { XR_TYPE_EVENT_DATA_BUFFER };
        }
        return (int)g_State;
    }

    // 1 while the session runs (frames may be begun).
    NRI_INTEROP_API int Nri_XrSessionRunning()
    {
        return g_Running ? 1 : 0;
    }

    // 1 once after the head's frame changed under the app (LOCAL recentred by the system, the session begun
    // again): the app's recentre is to be made again on the next views.
    NRI_INTEROP_API int Nri_XrRecentreRequested()
    {
        const bool requested = g_RecentreRequested;
        g_RecentreRequested = false;
        return requested ? 1 : 0;
    }

    // 1 once the runtime has asked the app to exit (the session exiting or lost).
    NRI_INTEROP_API int Nri_XrExitRequested()
    {
        return g_ExitRequested ? 1 : 0;
    }

    // The controllers, read once a frame: 1 when the place button went down since the last read, else 0 (0 too
    // while the session isn't focused, or without controllers).
    NRI_INTEROP_API int Nri_XrSyncInput()
    {
        g_Turn.value = g_Steer.value = g_Pace.value = 0.0f;
        g_InputActive = false;
        if (g_ActionSet == XR_NULL_HANDLE || g_Session == XR_NULL_HANDLE)
            return 0;
        XrActiveActionSet active = { g_ActionSet, XR_NULL_PATH };
        XrActionsSyncInfo sync = { XR_TYPE_ACTIONS_SYNC_INFO };
        sync.countActiveActionSets = 1;
        sync.activeActionSets = &active;
        if (Proc<PFN_xrSyncActions>("xrSyncActions")(g_Session, &sync) != XR_SUCCESS)
        {
            g_PlaceHeld = g_Turn.held = g_Steer.held = g_Pace.held = true;
            return 0;
        }
        ReadAxis(g_Turn);
        g_InputActive = ReadAxis(g_Steer);
        ReadAxis(g_Pace);
        XrActionStateGetInfo get = { XR_TYPE_ACTION_STATE_GET_INFO };
        get.action = g_PlaceAction;
        XrActionStateBoolean place = { XR_TYPE_ACTION_STATE_BOOLEAN };
        if (XR_FAILED(Proc<PFN_xrGetActionStateBoolean>("xrGetActionStateBoolean")(g_Session, &get, &place)))
            return 0;
        const bool down = place.isActive && place.currentState;
        const bool pressed = down && !g_PlaceHeld;
        g_PlaceHeld = down;
        return pressed ? 1 : 0;
    }

    // The turn stick as Nri_XrSyncInput read it: -1 full left to 1 full right, 0 without one.
    NRI_INTEROP_API float Nri_XrTurnAxis()
    {
        return g_Turn.value;
    }

    // The left stick as Nri_XrSyncInput read it: -1 full left to 1 full right, 0 without one.
    NRI_INTEROP_API float Nri_XrSteerAxis()
    {
        return g_Steer.value;
    }

    // And -1 full back to 1 full forward.
    NRI_INTEROP_API float Nri_XrPaceAxis()
    {
        return g_Pace.value;
    }

    // Whether a controller gave the left stick at the last Nri_XrSyncInput.
    NRI_INTEROP_API int Nri_XrInputActive()
    {
        return g_InputActive ? 1 : 0;
    }

    // A frame: waits for the runtime's pace, begins it and locates both views at its display time. Returns 1
    // when it should be rendered (the views known); 0 otherwise, the frame still to be ended (Nri_XrEndFrame 0).
    // -1 when no frame was begun (the session isn't running, or the wait failed): nothing to end.
    NRI_INTEROP_API int Nri_XrBeginFrame()
    {
        g_FrameBegun = false;
        g_ViewsValid = false;
        if (!g_Running)
            return -1;
        XrFrameState state = { XR_TYPE_FRAME_STATE };
        XrFrameWaitInfo wait = { XR_TYPE_FRAME_WAIT_INFO };
        if (XR_FAILED(Proc<PFN_xrWaitFrame>("xrWaitFrame")(g_Session, &wait, &state)))
            return -1;
        XrFrameBeginInfo begin = { XR_TYPE_FRAME_BEGIN_INFO };
        if (XR_FAILED(Proc<PFN_xrBeginFrame>("xrBeginFrame")(g_Session, &begin)))
            return -1;
        g_FrameBegun = true;
        g_FrameSeconds = g_DisplayTime != 0 ? (state.predictedDisplayTime - g_DisplayTime) * 1e-9 : 0.0;
        g_DisplayTime = state.predictedDisplayTime;
        if (!state.shouldRender)
            return 0;
        XrViewLocateInfo locate = { XR_TYPE_VIEW_LOCATE_INFO };
        locate.viewConfigurationType = XR_VIEW_CONFIGURATION_TYPE_PRIMARY_STEREO;
        locate.displayTime = g_DisplayTime;
        locate.space = g_Space;
        XrViewState viewState = { XR_TYPE_VIEW_STATE };
        uint32_t count = 0;
        g_Views[0] = { XR_TYPE_VIEW };
        g_Views[1] = { XR_TYPE_VIEW };
        XrResult result = Proc<PFN_xrLocateViews>("xrLocateViews")(g_Session, &locate, &viewState, 2, &count, g_Views);
        g_ViewsValid = XR_SUCCEEDED(result) && count == 2 && ViewsLocated(viewState);
        return g_ViewsValid ? 1 : 0;
    }

    // The time from the last frame's display to this one's (Nri_XrBeginFrame's), seconds, as the runtime predicts it; 0
    // for the first: what to move the world on by.
    NRI_INTEROP_API double Nri_XrFrameSeconds()
    {
        return g_FrameSeconds;
    }

    // The frame's views into dst[0..21]: per view (left, right) its position (3), its orientation (x y z w)
    // and its angles left, right, up, down (radians): 11 floats each.
    NRI_INTEROP_API void Nri_XrViews(float* dst)
    {
        for (int k = 0; k < 2; k++)
        {
            const XrView& v = g_Views[k];
            float* out = dst + k * 11;
            out[0] = v.pose.position.x;
            out[1] = v.pose.position.y;
            out[2] = v.pose.position.z;
            out[3] = v.pose.orientation.x;
            out[4] = v.pose.orientation.y;
            out[5] = v.pose.orientation.z;
            out[6] = v.pose.orientation.w;
            out[7] = v.fov.angleLeft;
            out[8] = v.fov.angleRight;
            out[9] = v.fov.angleUp;
            out[10] = v.fov.angleDown;
        }
    }

    // The swapchain image to render this frame into (acquired and waited for): its index, or -1.
    NRI_INTEROP_API int Nri_XrAcquireImage()
    {
        if (g_Swapchain == XR_NULL_HANDLE)
            return -1;
        uint32_t index = 0;
        XrSwapchainImageAcquireInfo acquire = { XR_TYPE_SWAPCHAIN_IMAGE_ACQUIRE_INFO };
        if (XR_FAILED(Proc<PFN_xrAcquireSwapchainImage>("xrAcquireSwapchainImage")(g_Swapchain, &acquire, &index)))
            return -1;
        XrSwapchainImageWaitInfo wait = { XR_TYPE_SWAPCHAIN_IMAGE_WAIT_INFO };
        wait.timeout = XR_INFINITE_DURATION;
        if (XR_FAILED(Proc<PFN_xrWaitSwapchainImage>("xrWaitSwapchainImage")(g_Swapchain, &wait)))
            return -1;
        return (int)index;
    }

    // Gives the acquired image back (after the work rendering it was submitted, on the session's queue).
    NRI_INTEROP_API void Nri_XrReleaseImage()
    {
        if (g_Swapchain == XR_NULL_HANDLE)
            return;
        XrSwapchainImageReleaseInfo release = { XR_TYPE_SWAPCHAIN_IMAGE_RELEASE_INFO };
        Proc<PFN_xrReleaseSwapchainImage>("xrReleaseSwapchainImage")(g_Swapchain, &release);
    }

    // Ends the frame Nri_XrBeginFrame began: rendered 1, both eyes' layers as one projection layer (the
    // views located); 0, no layers.
    NRI_INTEROP_API void Nri_XrEndFrame(int rendered)
    {
        if (!g_FrameBegun)
            return;
        g_FrameBegun = false;
        XrCompositionLayerProjectionView views[2] = { { XR_TYPE_COMPOSITION_LAYER_PROJECTION_VIEW }, { XR_TYPE_COMPOSITION_LAYER_PROJECTION_VIEW } };
        XrCompositionLayerProjection projection = { XR_TYPE_COMPOSITION_LAYER_PROJECTION };
        const XrCompositionLayerBaseHeader* layers[1] = { (const XrCompositionLayerBaseHeader*)&projection };
        XrFrameEndInfo end = { XR_TYPE_FRAME_END_INFO };
        end.displayTime = g_DisplayTime;
        end.environmentBlendMode = XR_ENVIRONMENT_BLEND_MODE_OPAQUE;
        if (rendered && g_ViewsValid && g_Swapchain != XR_NULL_HANDLE)
        {
            for (int k = 0; k < 2; k++)
            {
                views[k].pose = g_Views[k].pose;
                views[k].fov = g_Views[k].fov;
                views[k].subImage.swapchain = g_Swapchain;
                views[k].subImage.imageRect.offset = { 0, 0 };
                views[k].subImage.imageRect.extent = { (int32_t)g_Width, (int32_t)g_Height };
                views[k].subImage.imageArrayIndex = (uint32_t)k;
            }
            projection.space = g_Space;
            projection.viewCount = 2;
            projection.views = views;
            end.layerCount = 1;
            end.layers = layers;
        }
        Proc<PFN_xrEndFrame>("xrEndFrame")(g_Session, &end);
    }

    // Everything OpenXR made, in reverse (after the device is idle; before it's destroyed).
    NRI_INTEROP_API void Nri_XrDestroy()
    {
        DestroySwapchain();
        DestroyInput();
        if (g_Space != XR_NULL_HANDLE)
        {
            Proc<PFN_xrDestroySpace>("xrDestroySpace")(g_Space);
            g_Space = XR_NULL_HANDLE;
        }
        if (g_Session != XR_NULL_HANDLE)
        {
            Proc<PFN_xrDestroySession>("xrDestroySession")(g_Session);
            g_Session = XR_NULL_HANDLE;
        }
        if (g_Instance != XR_NULL_HANDLE)
        {
            Proc<PFN_xrDestroyInstance>("xrDestroyInstance")(g_Instance);
            g_Instance = XR_NULL_HANDLE;
        }
        g_Running = false;
        g_ExitRequested = false;
        g_RecentreRequested = false;
        g_State = XR_SESSION_STATE_UNKNOWN;
        g_InstanceExtensions.clear();
        g_DeviceExtensions.clear();
        g_InstanceExtensionPointers.clear();
        g_DeviceExtensionPointers.clear();
        g_Device = nullptr;
    }
}
