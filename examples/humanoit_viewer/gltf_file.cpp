// The libraries humanoit_viewer reads its characters' images with (gltf_character.ts makes them of what's here): stb_image for
// those of the glTF files Donut_OpenGltfFile opens, and its zlib for fbx_file.ts.
// Donut_* functions (core/interop/gltf_file.d.ts; gltf_file.ts wraps them as GltfTools).

#include <cstdint>
#include <cstring>
#include <filesystem>
#include <string>

#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#ifndef NOMINMAX
#define NOMINMAX
#endif
#include <windows.h>
#else
#include <dlfcn.h>
#endif

#include <stb_image.h>

#include "../../core/donut_api.h"
#include "../../core/gltf_file.h"

namespace
{
    // The directory of the executable, or of donut_interop_shared under the JIT (where media/ is).
    std::filesystem::path ModuleDirectory()
    {
#ifdef _WIN32
        HMODULE module = nullptr;
        GetModuleHandleExW(GET_MODULE_HANDLE_EX_FLAG_FROM_ADDRESS | GET_MODULE_HANDLE_EX_FLAG_UNCHANGED_REFCOUNT,
            reinterpret_cast<LPCWSTR>(&ModuleDirectory), &module);
        wchar_t path[MAX_PATH] = {};
        GetModuleFileNameW(module, path, MAX_PATH);
        return std::filesystem::path(path).parent_path();
#else
        Dl_info info = {};
        if (dladdr(reinterpret_cast<void*>(&ModuleDirectory), &info) && info.dli_fname && info.dli_fname[0])
            return std::filesystem::absolute(info.dli_fname).parent_path();
        return std::filesystem::current_path();
#endif
    }
}

extern "C"
{
    // (Any number of threads can at once.)
    DONUT_API int* Donut_DecodeGltfFileImage(int image, GltfFile* gltfFile, int* size)
    {
        const cgltf_image& source = gltfFile->data->images[image];
        int channels = 0;
        stbi_uc* texels = nullptr;
        if (source.buffer_view)
        {
            if (const uint8_t* bytes = cgltf_buffer_view_data(source.buffer_view))
                texels = stbi_load_from_memory(bytes, int(source.buffer_view->size), &size[0], &size[1], &channels, 4);
        }
        else if (source.uri && std::strncmp(source.uri, "data:", 5) != 0)
        {
            std::string uri = source.uri;
            uri.resize(cgltf_decode_uri(uri.data()));
            texels = stbi_load((gltfFile->folder / std::filesystem::u8path(uri)).string().c_str(), &size[0], &size[1], &channels, 4);
        }
        if (!texels)
            size[0] = size[1] = 0;
        return reinterpret_cast<int*>(texels);
    }

    DONUT_API void Donut_FreeGltfImage(int* texels)
    {
        stbi_image_free(texels);
    }

    DONUT_API const char* Donut_FindGltfPath(const char* path)
    {
        static std::string found;
        std::filesystem::path file = std::filesystem::u8path(path);
        std::error_code error;
        if (file.is_relative() && !std::filesystem::exists(file, error))
            file = ModuleDirectory() / file;
        found = file.u8string();
        return found.c_str();
    }

    DONUT_API bool Donut_InflateGltfData(const uint8_t* packed, int packedSize, bool hasHeader, uint8_t* dst, int size)
    {
        const auto* from = reinterpret_cast<const char*>(packed);
        auto* to = reinterpret_cast<char*>(dst);
        return size == (hasHeader ? stbi_zlib_decode_buffer(to, size, from, packedSize)
            : stbi_zlib_decode_noheader_buffer(to, size, from, packedSize));
    }

    DONUT_API int Donut_HasRtxcrHair()
    {
#ifdef HUMANOIT_WITH_RTXCR
        return 1;
#else
        return 0;
#endif
    }
}
