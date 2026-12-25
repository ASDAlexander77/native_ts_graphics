// The libraries humanoit_viewer reads its characters with (gltf_character.ts makes them of what's here): glTF files through
// cgltf, their JSON and their accessors' numbers; their images through stb_image, and its zlib for fbx_file.ts.
// Donut_* functions (core/interop/gltf_file.d.ts; gltf_file.ts wraps them as GltfFile).

#include <cstdint>
#include <cstring>
#include <filesystem>
#include <memory>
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

#include <cgltf.h>
#include <stb_image.h>
#include <donut/core/log.h>

#include "../../core/donut_api.h"

struct GltfFile
{
    std::filesystem::path folder;
    std::unique_ptr<cgltf_data, decltype(&cgltf_free)> data{ nullptr, cgltf_free };
    std::string json;
};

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

    GltfFile* Fail(const char* what, const std::filesystem::path& file)
    {
        donut::log::error("Donut_OpenGltfFile: %s %s", what, file.string().c_str());
        return nullptr;
    }
}

extern "C"
{
    // A .glb or .gltf file with its buffers, its path relative to the executable's directory or absolute. Null (after
    // logging why) if it can't be read or isn't valid.
    DONUT_API GltfFile* Donut_OpenGltfFile(const char* path)
    {
        std::filesystem::path file = std::filesystem::u8path(path);
        if (file.is_relative())
            file = ModuleDirectory() / file;
        auto opened = std::make_unique<GltfFile>();
        cgltf_options options{};
        cgltf_data* data = nullptr;
        if (cgltf_parse_file(&options, file.string().c_str(), &data) != cgltf_result_success)
            return Fail("cannot read", file);
        opened->data.reset(data);
        if (cgltf_load_buffers(&options, data, file.string().c_str()) != cgltf_result_success)
            return Fail("cannot read the buffers of", file);
        if (cgltf_validate(data) != cgltf_result_success)
            return Fail("invalid glTF:", file);
        opened->folder = file.parent_path();
        opened->json.assign(data->json, data->json_size);
        return opened.release();
    }

    DONUT_API void Donut_CloseGltfFile(GltfFile* gltfFile)
    {
        delete gltfFile;
    }

    DONUT_API const char* Donut_GetGltfFileJson(GltfFile* gltfFile)
    {
        return gltfFile->json.c_str();
    }

    DONUT_API bool Donut_ReadGltfFileFloats(GltfFile* gltfFile, int accessor, float* dst, int count)
    {
        return cgltf_accessor_unpack_floats(&gltfFile->data->accessors[accessor], dst, cgltf_size(count)) == cgltf_size(count);
    }

    DONUT_API bool Donut_ReadGltfFileIndices(GltfFile* gltfFile, int accessor, int* dst, int count)
    {
        return cgltf_accessor_unpack_indices(&gltfFile->data->accessors[accessor], dst, sizeof(int), cgltf_size(count)) == cgltf_size(count);
    }

    // (Any number of threads can at once.)
    DONUT_API int* Donut_DecodeGltfFileImage(GltfFile* gltfFile, int image, int* size)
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
