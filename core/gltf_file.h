// A glTF file that cgltf has read, which TypeScript reads through Donut_OpenGltfFile and the functions with it
// (core/donut_interop.cpp; core/interop/assets.d.ts). Its images: examples/humanoit_viewer/gltf_file.cpp.
#pragma once

#include <filesystem>
#include <memory>
#include <string>

#include <cgltf.h>

struct GltfFile
{
    std::filesystem::path folder;
    std::unique_ptr<cgltf_data, decltype(&cgltf_free)> data{ nullptr, cgltf_free };
    std::string json;
};
