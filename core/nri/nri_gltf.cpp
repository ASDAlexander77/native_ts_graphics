// glTF files for TypeScript, read by cgltf: their JSON (core/json_tree.ts makes a tree of it) and
// their accessors' numbers. core/nri_donut_scene.ts makes Donut's scenes of them.

#include <cstdio>
#include <memory>
#include <string>

#include "cgltf.h"

#ifdef _WIN32
#define NRI_INTEROP_API __declspec(dllexport)
#else
#define NRI_INTEROP_API __attribute__((visibility("default")))
#endif

// nri_interop.cpp's.
std::string NriLibraryPath(const char* path);

struct NriGltfFile
{
    std::unique_ptr<cgltf_data, decltype(&cgltf_free)> data{ nullptr, cgltf_free };
    std::string json;
    std::string imageUri;
};

extern "C"
{
    // A .gltf or .glb file with its buffers, path relative to the library's folder; null (after
    // printing why) if it can't be read.
    NRI_INTEROP_API NriGltfFile* Nri_OpenGltfFile(const char* path)
    {
        const std::string fileName = NriLibraryPath(path);
        auto file = std::make_unique<NriGltfFile>();
        cgltf_options options{};
        cgltf_data* data = nullptr;
        cgltf_result result = cgltf_parse_file(&options, fileName.c_str(), &data);
        file->data.reset(data);
        if (result == cgltf_result_success)
            result = cgltf_load_buffers(&options, data, fileName.c_str());
        if (result != cgltf_result_success)
        {
            printf("ERROR: cannot parse %s\n", fileName.c_str());
            return nullptr;
        }
        file->json.assign(data->json, data->json_size);
        return file.release();
    }

    NRI_INTEROP_API void Nri_CloseGltfFile(NriGltfFile* file)
    {
        delete file;
    }

    // Its JSON, valid as long as it is.
    NRI_INTEROP_API const char* Nri_GetGltfFileJson(NriGltfFile* file)
    {
        return file->json.c_str();
    }

    // An image's file as its uri names it, "" for one in a buffer; valid until the next call.
    NRI_INTEROP_API const char* Nri_GetGltfFileImageUri(NriGltfFile* file, int image)
    {
        const char* uri = file->data->images[image].uri;
        file->imageUri = uri ? uri : "";
        file->imageUri.resize(cgltf_decode_uri(file->imageUri.data()));
        return file->imageUri.c_str();
    }

    // Up to count of an accessor's numbers, its components one after the other, as floats (a
    // normalized integer's from 0 or -1 to 1) or as indices; how many it read.
    NRI_INTEROP_API int Nri_ReadGltfFileFloats(NriGltfFile* file, int accessor, float* dst, int count)
    {
        return int(cgltf_accessor_unpack_floats(&file->data->accessors[accessor], dst, cgltf_size(count)));
    }

    NRI_INTEROP_API int Nri_ReadGltfFileIndices(NriGltfFile* file, int accessor, int* dst, int count)
    {
        return int(cgltf_accessor_unpack_indices(&file->data->accessors[accessor], dst, sizeof(int), cgltf_size(count)));
    }
}
