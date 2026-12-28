// Intel Open Image Denoise (github.com/RenderKit/oidn, Apache 2.0): its C API behind the functions of
// core/interop/oidn.d.ts. Its prebuilt library is loaded at run time from oidn/ beside this module, so that an
// executable without it still starts (Donut_CreateOidn returns null); the library finds its device modules there too.
//
// The images are in host memory, copied to and from the device's: it is CUDA, HIP, SYCL or the CPU, not D3D12 or
// Vulkan.

#include <donut/core/log.h>

#include <array>
#include <cstddef>
#include <filesystem>
#include <memory>
#include <string>
#include <vector>

#include "../../core/donut_api.h"

#if defined(_WIN32) && defined(DONUT_WITH_OIDN)
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#include <OpenImageDenoise/oidn.h>

// The functions used of the library.
#define OIDN_FUNCTIONS(X) \
    X(oidnNewDevice) X(oidnCommitDevice) X(oidnReleaseDevice) X(oidnGetDeviceError) X(oidnGetDeviceInt) \
    X(oidnGetNumPhysicalDevices) X(oidnGetPhysicalDeviceInt) X(oidnGetPhysicalDeviceString) \
    X(oidnNewBuffer) X(oidnReleaseBuffer) X(oidnWriteBuffer) X(oidnReadBuffer) \
    X(oidnNewFilter) X(oidnReleaseFilter) X(oidnSetFilterImage) X(oidnSetFilterBool) X(oidnCommitFilter) X(oidnExecuteFilter)

struct Oidn
{
    // OidnImage's
    enum { Color, Albedo, Normal, Output, ImageCount };

    HMODULE module = nullptr;
#define OIDN_MEMBER(name) decltype(&::name) name = nullptr;
    OIDN_FUNCTIONS(OIDN_MEMBER)
#undef OIDN_MEMBER
    OIDNDevice device = nullptr;
    std::string deviceName;

    size_t byteSize = 0;    // of an image
    std::array<std::vector<float>, ImageCount> images;
    std::array<OIDNBuffer, ImageCount> buffers = {};
    OIDNFilter filter = nullptr;

    ~Oidn()
    {
        ReleaseImages();
        if (device)
            oidnReleaseDevice(device);
        // The library stays loaded: its device modules' threads don't expect it to go.
    }

    void ReleaseImages()
    {
        if (filter)
            oidnReleaseFilter(filter);
        filter = nullptr;
        for (OIDNBuffer& buffer : buffers)
        {
            if (buffer)
                oidnReleaseBuffer(buffer);
            buffer = nullptr;
        }
        byteSize = 0;
    }

    // Logs the device's error, if there is one.
    bool Check(const char* what)
    {
        const char* message = nullptr;
        if (oidnGetDeviceError(device, &message) == OIDN_ERROR_NONE)
            return true;
        donut::log::warning("Open Image Denoise: %s: %s", what, message ? message : "unknown error");
        return false;
    }
};

namespace
{
    // The folder of the module holding this code: the executable, or donut_interop_shared under the JIT.
    std::filesystem::path OidnDirectory()
    {
        HMODULE handle = nullptr;
        GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT,
            reinterpret_cast<LPCWSTR>(&OidnDirectory), &handle);
        std::wstring path(32768, L'\0');
        path.resize(GetModuleFileNameW(handle, path.data(), DWORD(path.size())));
        return std::filesystem::path(path).parent_path() / "oidn";
    }

    const char* DeviceTypeName(int type)
    {
        switch (type)
        {
        case OIDN_DEVICE_TYPE_CPU: return "CPU";
        case OIDN_DEVICE_TYPE_SYCL: return "SYCL";
        case OIDN_DEVICE_TYPE_CUDA: return "CUDA";
        case OIDN_DEVICE_TYPE_HIP: return "HIP";
        case OIDN_DEVICE_TYPE_METAL: return "Metal";
        default: return "unknown";
        }
    }
}

extern "C"
{
    DONUT_API Oidn* Donut_CreateOidn()
    {
        auto oidn = std::make_unique<Oidn>();
        const std::filesystem::path path = OidnDirectory() / "OpenImageDenoise.dll";
        // The library's folder in the search for the DLLs it needs, not the executable's.
        oidn->module = LoadLibraryExW(path.c_str(), nullptr, LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_DEFAULT_DIRS);
        if (!oidn->module)
        {
            donut::log::warning("Open Image Denoise: cannot load %s (error %u)", path.string().c_str(), unsigned(GetLastError()));
            return nullptr;
        }
#define OIDN_LOAD(name) \
        oidn->name = reinterpret_cast<decltype(oidn->name)>(GetProcAddress(oidn->module, #name)); \
        if (!oidn->name) \
        { \
            donut::log::warning("Open Image Denoise: %s has no " #name, path.string().c_str()); \
            return nullptr; \
        }
        OIDN_FUNCTIONS(OIDN_LOAD)
#undef OIDN_LOAD

        // The default device is the physical device 0, the fastest.
        if (oidn->oidnGetNumPhysicalDevices() == 0)
        {
            donut::log::warning("Open Image Denoise: no supported device");
            return nullptr;
        }
        oidn->device = oidn->oidnNewDevice(OIDN_DEVICE_TYPE_DEFAULT);
        if (!oidn->device)
        {
            const char* message = nullptr;
            oidn->oidnGetDeviceError(nullptr, &message);
            donut::log::warning("Open Image Denoise: cannot create a device: %s", message ? message : "unknown error");
            return nullptr;
        }
        oidn->oidnCommitDevice(oidn->device);
        if (!oidn->Check("cannot set up the device"))
            return nullptr;
        const char* name = oidn->oidnGetPhysicalDeviceString(0, "name");
        oidn->deviceName = std::string(name ? name : "unknown device") + " (" +
            DeviceTypeName(oidn->oidnGetDeviceInt(oidn->device, "type")) + ")";
        return oidn.release();
    }

    DONUT_API void Donut_DestroyOidn(Oidn* oidn)
    {
        delete oidn;
    }

    DONUT_API const char* Donut_GetOidnDeviceName(Oidn* oidn)
    {
        return oidn->deviceName.c_str();
    }

    DONUT_API bool Donut_ResizeOidn(Oidn* oidn, int width, int height)
    {
        oidn->ReleaseImages();
        const size_t floats = size_t(width) * size_t(height) * 3;
        for (int i = 0; i < Oidn::ImageCount; i++)
        {
            oidn->images[i].assign(floats, 0.0f);
            oidn->buffers[i] = oidn->oidnNewBuffer(oidn->device, floats * sizeof(float));
            if (!oidn->buffers[i])
            {
                oidn->Check("cannot create the images");
                return false;
            }
        }

        oidn->filter = oidn->oidnNewFilter(oidn->device, "RT");
        const char* names[Oidn::ImageCount] = { "color", "albedo", "normal", "output" };
        for (int i = 0; i < Oidn::ImageCount; i++)
            oidn->oidnSetFilterImage(oidn->filter, names[i], oidn->buffers[i], OIDN_FORMAT_FLOAT3, size_t(width), size_t(height), 0, 0, 0);
        oidn->oidnSetFilterBool(oidn->filter, "hdr", true);
        oidn->oidnSetFilterBool(oidn->filter, "cleanAux", true);
        oidn->oidnCommitFilter(oidn->filter);
        if (!oidn->Check("cannot create the filter"))
            return false;
        oidn->byteSize = floats * sizeof(float);
        return true;
    }

    DONUT_API void* Donut_GetOidnImage(Oidn* oidn, int image)
    {
        return oidn->images[image].data();
    }

    DONUT_API bool Donut_ExecuteOidn(Oidn* oidn)
    {
        if (oidn->byteSize == 0)
            return false;
        for (int i : { Oidn::Color, Oidn::Albedo, Oidn::Normal })
            oidn->oidnWriteBuffer(oidn->buffers[i], 0, oidn->byteSize, oidn->images[i].data());
        oidn->oidnExecuteFilter(oidn->filter);
        oidn->oidnReadBuffer(oidn->buffers[Oidn::Output], 0, oidn->byteSize, oidn->images[Oidn::Output].data());
        return oidn->Check("cannot denoise");
    }
}

#else

struct Oidn
{
};

extern "C"
{
    DONUT_API Oidn* Donut_CreateOidn()
    {
        donut::log::warning("Open Image Denoise: this build is without it (WITH_OIDN, Windows)");
        return nullptr;
    }

    DONUT_API void Donut_DestroyOidn(Oidn*) {}
    DONUT_API const char* Donut_GetOidnDeviceName(Oidn*) { return ""; }
    DONUT_API bool Donut_ResizeOidn(Oidn*, int, int) { return false; }
    DONUT_API void* Donut_GetOidnImage(Oidn*, int) { return nullptr; }
    DONUT_API bool Donut_ExecuteOidn(Oidn*) { return false; }
}

#endif
