// glTF characters for TypeScript (humanoit_viewer links it; see CMakeLists.txt): a .glb or .gltf file
// flattened into one vertex and one index buffer, its draws (a node's primitives), materials, textures
// (decoded, with their levels), node hierarchy, skins and animation clips. It keeps what Donut's
// importer drops and Humanoit's exports need: vertex colors (the brows', lashes' and teeth's pigment),
// KHR_texture_transform (the fabrics' tiling, each map its own) and
// KHR_materials_anisotropy (the hair cards' strand direction). Morph targets aren't read.
// Functions of no Donut object, so donut.ts doesn't wrap them and other examples don't link them.

#include <algorithm>
#include <array>
#include <cmath>
#include <cstdint>
#include <cstring>
#include <filesystem>
#include <future>
#include <thread>
#include <map>
#include <memory>
#include <string>
#include <tuple>
#include <utility>
#include <vector>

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
#include "fbx_motion.h"
#include "skirt_cloth.h"

namespace
{
    // shaders/humanoit_viewer.hlsl's vertex (108 bytes). A mesh without a skin has joint 0 at full
    // weight: its draw's palette entry is its node's transform.
    constexpr float SOLID = 32.f; // as thick as the skin's body gets for MeasureThickness, in millimetres

    struct CharacterVertex
    {
        float position[3];
        float normal[3];
        float tangent[4]; // w 0: none in the file
        float texCoord[2];
        float color[4];
        uint16_t joints[4];
        float weights[4];
        // How much the garment's folds, and the layers over it, hide from the light; the skin's place on the makeup's chart,
        // and how much of it is a lid's wet edge or the tear duct, where there's no makeup; and
        // the chart's row for the place's folds (humanoit_viewer_folds.hlsli), which the lips' outline doesn't bend.
        float shade[4];
        // How many millimetres of the skin light goes through to get here from behind, at most SOLID.
        float thickness = SOLID;
    };
    static_assert(sizeof(CharacterVertex) == 108, "the input layout of humanoit_viewer.ts");

    struct CharacterDraw
    {
        int node = 0;
        int skin = -1;
        int material = -1;
        int firstIndex = 0;
        int indexCount = 0;
        int baseVertex = 0;
    };

    struct CharacterMaterial
    {
        std::string name;
        // Base color (4), metallic, roughness, normal scale, alpha cutoff, anisotropy strength and rotation.
        float factors[10] = { 1, 1, 1, 1, 1, 1, 1, 0.5f, 0, 0 };
        int alphaMode = 0; // 0 opaque, 1 mask, 2 blend
        int doubleSided = 0;
        int textures[4] = { -1, -1, -1, -1 }; // base color, metallic-roughness, normal, anisotropy
        // Each of those maps' texture coordinates: u' = [0] u + [1] v + [2], v' = [3] u + [4] v + [5].
        float transforms[4][6] = { { 1, 0, 0, 0, 1, 0 }, { 1, 0, 0, 0, 1, 0 }, { 1, 0, 0, 0, 1, 0 }, { 1, 0, 0, 0, 1, 0 } };
        // Of an eye of Humanoit's: the iris' radius in its millimetres, the depth of the chamber before it and the wetness (0
        // to 1), and how it's exported: 0 with the relief as the base color's alpha, 1 as a normal map, 2 as the normal map of
        // an iris of Epic's. The first three are Humanoit's defaults.
        float eye[4] = { 6.04f, 0.55f, 0.62f, 0.f };
    };

    // A texture as a material uses it: the same image in sRGB (base colors) and in linear is two.
    struct CharacterTexture
    {
        const cgltf_image* image = nullptr;
        // Of an iris: the normal map its alpha is to be the height of, or whether that's to be none.
        const cgltf_image* relief = nullptr;
        bool flat = false;
        bool srgb = false;
        bool repeat = false;
        int width = 0;
        int height = 0;
        std::vector<std::vector<uint8_t>> levels;
    };

    struct CharacterSkin
    {
        std::vector<int> joints;
        std::vector<float> inverseBind; // 16 a joint
    };

    struct CharacterChannel
    {
        int node = 0;
        int path = 0;          // 0 translation, 1 rotation, 2 scale
        int interpolation = 0; // 0 linear, 1 step, 2 cubic spline
        int keyCount = 0;
        int firstTime = 0;
        int firstValue = 0;
    };

    // What an expression (a morph target, by name across the meshes) adds to a vertex: position, normal.
    struct MorphDelta
    {
        uint32_t vertex;
        float delta[6];
    };

    struct CharacterExpression
    {
        std::string name;
        float weight = 0.f; // the file's
        std::vector<MorphDelta> deltas;
    };

    // A mesh's weights over time, a value for each of its expressions a key.
    struct ExpressionTrack
    {
        std::vector<int> expressions;
        int interpolation = 0; // 0 linear, 1 step, 2 cubic spline
        std::vector<float> times;
        std::vector<float> values;
    };

    struct CharacterAnimation
    {
        std::string name;
        float duration = 0.f;
        std::vector<CharacterChannel> channels;
        std::vector<ExpressionTrack> expressionTracks;
    };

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

    // OpenGL's GL_REPEAT, a glTF sampler's default wrap mode.
    constexpr int GL_REPEAT_WRAP = 10497;

    // Donut's cgltf has no cgltf_find_accessor yet.
    const cgltf_accessor* FindAccessor(const cgltf_primitive* primitive, cgltf_attribute_type type, int index)
    {
        for (cgltf_size i = 0; i < primitive->attributes_count; ++i)
            if (primitive->attributes[i].type == type && primitive->attributes[i].index == index)
                return primitive->attributes[i].data;
        return nullptr;
    }

    // An attribute of the exporter's own, by its name in the file ("_OCCLUSION").
    const cgltf_accessor* FindOwnAccessor(const cgltf_primitive* primitive, const char* name)
    {
        for (cgltf_size i = 0; i < primitive->attributes_count; ++i)
            if (primitive->attributes[i].name && std::strcmp(primitive->attributes[i].name, name) == 0)
                return primitive->attributes[i].data;
        return nullptr;
    }

    void Normalize3(float* v)
    {
        const float length = std::sqrt(v[0] * v[0] + v[1] * v[1] + v[2] * v[2]);
        if (length > 0.f)
            for (int i = 0; i < 3; ++i)
                v[i] /= length;
    }

    // The translation, rotation (x, y, z, w) and scale of a matrix by columns.
    void Decompose(const float* m, float* trs)
    {
        float axes[3][3];
        for (int c = 0; c < 3; ++c)
        {
            trs[c] = m[12 + c];
            trs[7 + c] = std::sqrt(m[c * 4] * m[c * 4] + m[c * 4 + 1] * m[c * 4 + 1] + m[c * 4 + 2] * m[c * 4 + 2]);
        }
        const float det = m[0] * (m[5] * m[10] - m[6] * m[9]) - m[4] * (m[1] * m[10] - m[2] * m[9])
            + m[8] * (m[1] * m[6] - m[2] * m[5]);
        if (det < 0.f)
            trs[7] = -trs[7];
        for (int c = 0; c < 3; ++c)
            for (int r = 0; r < 3; ++r)
                axes[c][r] = trs[7 + c] != 0.f ? m[c * 4 + r] / trs[7 + c] : (r == c ? 1.f : 0.f);
        // The largest component first (Shepperd).
        const float trace = axes[0][0] + axes[1][1] + axes[2][2];
        float* q = trs + 3;
        if (trace > 0.f)
        {
            const float s = std::sqrt(trace + 1.f) * 2.f;
            q[3] = 0.25f * s;
            q[0] = (axes[1][2] - axes[2][1]) / s;
            q[1] = (axes[2][0] - axes[0][2]) / s;
            q[2] = (axes[0][1] - axes[1][0]) / s;
        }
        else
        {
            const int i = axes[0][0] > axes[1][1] ? (axes[0][0] > axes[2][2] ? 0 : 2) : (axes[1][1] > axes[2][2] ? 1 : 2);
            const int j = (i + 1) % 3;
            const int k = (i + 2) % 3;
            const float s = std::sqrt(std::max(1.f + axes[i][i] - axes[j][j] - axes[k][k], 1e-12f)) * 2.f;
            q[i] = 0.25f * s;
            q[3] = (axes[j][k] - axes[k][j]) / s;
            q[j] = (axes[i][j] + axes[j][i]) / s;
            q[k] = (axes[i][k] + axes[k][i]) / s;
        }
    }

    // An image's RGBA8 texels, nothing if it can't be decoded; stbi_image_free frees them.
    stbi_uc* DecodeImage(const cgltf_image& image, const std::filesystem::path& folder, int& width, int& height)
    {
        int channels = 0;
        if (image.buffer_view)
        {
            const uint8_t* bytes = cgltf_buffer_view_data(image.buffer_view);
            return bytes ? stbi_load_from_memory(bytes, int(image.buffer_view->size), &width, &height, &channels, 4) : nullptr;
        }
        if (!image.uri || strncmp(image.uri, "data:", 5) == 0)
            return nullptr;
        std::string uri = image.uri;
        uri.resize(cgltf_decode_uri(uri.data()));
        return stbi_load((folder / std::filesystem::u8path(uri)).string().c_str(), &width, &height, &channels, 4);
    }

    // Puts the height a normal map of Humanoit's (cornea.js' portableEye) was made of back into the alpha of texels as large:
    // its slopes are the differences of the texels to both sides, and it's 0.5 at the image's edges. They're added up along
    // each row and column, what's left at the end is spread over the way, and the two are averaged.
    void RestoreHeight(uint8_t* texels, const uint8_t* normals, int width, int height)
    {
        std::vector<float> sum(size_t(width) * size_t(height), 0.f);
        auto integrate = [&](int first, int step, int count, int axis)
        {
            std::vector<float> line(size_t(count), 0.f);
            // Even and odd texels are apart from each other.
            for (int start = 0; start < 2; ++start)
            {
                int last = start;
                for (int i = start + 2; i < count; i += 2)
                {
                    const uint8_t* n = &normals[size_t(first + (i - 1) * step) * 4];
                    const float z = std::max((float(n[2]) - 127.5f) / 127.5f, 0.05f);
                    // (A flat texel's 127.5 is stored as 128.)
                    const float slope = n[axis] == 128 ? 0.f : (float(n[axis]) - 127.5f) / 127.5f / z;
                    line[size_t(i)] = line[size_t(i - 2)] - slope;
                    last = i;
                }
                const float rest = line[size_t(last)];
                for (int i = start; i <= last; i += 2)
                    line[size_t(i)] -= rest * float(i - start) / float(std::max(last - start, 1));
            }
            for (int i = 0; i < count; ++i)
                sum[size_t(first + i * step)] += 0.5f * line[size_t(i)];
        };
        for (int y = 0; y < height; ++y)
            integrate(y * width, 1, width, 0);
        for (int x = 0; x < width; ++x)
            integrate(x, width, height, 1);
        for (size_t i = 0; i < sum.size(); ++i)
            texels[i * 4 + 3] = uint8_t(std::clamp(128.f + 255.f * sum[i] + 0.5f, 0.f, 255.f));
    }

    // Decodes the image and makes its levels down to 1 x 1, each texel the average of the four over it:
    // of their linear values for sRGB, their colors weighted by their alpha (a cutout's edge doesn't
    // take the color of what isn't there). Returns false if it can't be decoded.
    bool DecodeTexture(CharacterTexture& texture, const std::filesystem::path& folder)
    {
        stbi_uc* pixels = DecodeImage(*texture.image, folder, texture.width, texture.height);
        if (!pixels)
            return false;
        if (texture.relief || texture.flat)
        {
            const size_t count = size_t(texture.width) * size_t(texture.height);
            for (size_t i = 0; i < count; ++i)
                pixels[i * 4 + 3] = 128;
            int width = 0;
            int height = 0;
            stbi_uc* normals = texture.relief ? DecodeImage(*texture.relief, folder, width, height) : nullptr;
            if (normals && width == texture.width && height == texture.height)
                RestoreHeight(pixels, normals, width, height);
            stbi_image_free(normals);
        }
        texture.levels.emplace_back(pixels, pixels + size_t(texture.width) * size_t(texture.height) * 4);
        stbi_image_free(pixels);

        float toLinear[256];
        for (int i = 0; i < 256; ++i)
        {
            const float c = float(i) / 255.f;
            toLinear[i] = !texture.srgb ? c : c <= 0.04045f ? c / 12.92f : std::pow((c + 0.055f) / 1.055f, 2.4f);
        }
        auto encode = [&](float c)
        {
            if (texture.srgb)
                c = c <= 0.0031308f ? c * 12.92f : 1.055f * std::pow(c, 1.f / 2.4f) - 0.055f;
            return uint8_t(std::clamp(c * 255.f + 0.5f, 0.f, 255.f));
        };
        int width = texture.width;
        int height = texture.height;
        while (width > 1 || height > 1)
        {
            const std::vector<uint8_t>& above = texture.levels.back();
            const int w = std::max(width / 2, 1);
            const int h = std::max(height / 2, 1);
            std::vector<uint8_t> level(size_t(w) * size_t(h) * 4);
            for (int y = 0; y < h; ++y)
                for (int x = 0; x < w; ++x)
                {
                    float sum[3] = {};
                    float plain[3] = {};
                    float alpha = 0.f;
                    for (int k = 0; k < 4; ++k)
                    {
                        const int sx = std::min(x * 2 + (k & 1), width - 1);
                        const int sy = std::min(y * 2 + (k >> 1), height - 1);
                        const uint8_t* texel = &above[(size_t(sy) * size_t(width) + size_t(sx)) * 4];
                        const float a = float(texel[3]) / 255.f;
                        alpha += a;
                        for (int c = 0; c < 3; ++c)
                        {
                            sum[c] += toLinear[texel[c]] * a;
                            plain[c] += toLinear[texel[c]];
                        }
                    }
                    uint8_t* out = &level[(size_t(y) * size_t(w) + size_t(x)) * 4];
                    for (int c = 0; c < 3; ++c)
                        out[c] = encode(alpha > 0.f ? sum[c] / alpha : plain[c] * 0.25f);
                    out[3] = uint8_t(std::clamp(alpha * 0.25f * 255.f + 0.5f, 0.f, 255.f));
                }
            texture.levels.push_back(std::move(level));
            width = w;
            height = h;
        }
        return true;
    }
}

struct GltfCharacter
{
    std::vector<CharacterVertex> vertices;
    std::vector<float> openness; // how much of what's around sees each vertex (MeasureVisibility)
    std::vector<uint32_t> indices;
    std::vector<CharacterDraw> draws;
    std::vector<CharacterMaterial> materials;
    std::vector<CharacterTexture> textures;
    std::vector<CharacterSkin> skins;
    std::vector<CharacterAnimation> animations;
    std::vector<float> keys;
    std::vector<std::string> nodeNames;
    std::vector<int> nodeParents;
    std::vector<int> nodeOrder; // parents before their children
    std::vector<float> nodeTransforms; // 10 a node: translation, rotation, scale
    std::vector<CharacterExpression> expressions;
    // What the expressions add to every vertex now, 6 floats each, and the weights that made it.
    std::vector<float> morphs;
    std::vector<float> blendedWeights;
    // The vertices any expression moves are among these.
    int firstMorphed = 0;
    int endMorphed = 0;
    // What SampleHair finds: every strand's points and linear colors, HAIR_STATIONS of 3 floats each, and its card.
    static constexpr int HAIR_STATIONS = 24;
    std::vector<float> hairPoints;
    std::vector<float> hairColors;
    std::vector<int> hairCards;
    // Of hair that is strands in the file: half their width at the root (0: cards), how many of them there are for one
    // SampleHair found, and their joint in the draw's skin.
    std::array<float, 3> hairRibbons = { 0.f, 1.f, 0.f };
    // The clothes' skirts, if FindSkirts has found any.
    SkirtCloth skirt;
    // What FindEye finds, for CopyEye.
    struct EyePoint
    {
        uint32_t vertices[3];
        float weights[3];
        float positions[3][3];
    };
    static constexpr int LID_STATIONS = 33;
    struct CharacterEye
    {
        EyePoint poles[4]; // the ends of the ball along x and y
        EyePoint lids[2][LID_STATIONS]; // the upper and the lower one's, from the nose to the temple
        float millimetre = 0.f; // Humanoit's, of which its eye's texture has 26.18 across
    };
    std::array<CharacterEye, 2> eyes; // the left and the right one
    // Around the opening CutNeck leaves, 14 floats a vertex: position, normal, joints, weights.
    std::vector<float> neckRing;
    // The base color there, linear.
    std::array<float, 3> ringTone{};

    bool Load(const char* path)
    {
        std::filesystem::path file = std::filesystem::u8path(path);
        if (file.is_relative())
            file = ModuleDirectory() / file;

        cgltf_options options{};
        cgltf_data* parsed = nullptr;
        if (cgltf_parse_file(&options, file.string().c_str(), &parsed) != cgltf_result_success)
            return Fail("cannot read", file);
        const std::unique_ptr<cgltf_data, decltype(&cgltf_free)> data(parsed, cgltf_free);
        if (cgltf_load_buffers(&options, parsed, file.string().c_str()) != cgltf_result_success)
            return Fail("cannot read the buffers of", file);
        if (cgltf_validate(parsed) != cgltf_result_success)
            return Fail("invalid glTF:", file);
        for (cgltf_size i = 0; i < data->extensions_required_count; ++i)
        {
            const std::string name = data->extensions_required[i];
            if (name != "KHR_texture_transform" && name != "KHR_materials_anisotropy" && name != "KHR_materials_clearcoat"
                && name != "KHR_materials_ior" && name != "KHR_materials_transmission" && name != "KHR_materials_volume")
                return Fail(("unsupported extension " + name + " required by").c_str(), file);
        }

        for (cgltf_size i = 0; i < data->materials_count; ++i)
            AddMaterial(data->materials[i], file.parent_path());
        materials.emplace_back(); // for the primitives without one
        LoadNodes(*data);
        for (cgltf_size i = 0; i < data->nodes_count; ++i)
            if (data->nodes[i].mesh && !AddMesh(*data, data->nodes[i]))
                return Fail("unsupported geometry in", file);
        if (draws.empty())
            return Fail("no triangles in", file);
        morphs.assign(vertices.size() * 6, 0.f);
        blendedWeights.assign(expressions.size(), 0.f);
        for (cgltf_size i = 0; i < data->skins_count; ++i)
            AddSkin(*data, data->skins[i]);
        for (cgltf_size i = 0; i < data->animations_count; ++i)
            AddAnimation(*data, data->animations[i]);
        MeasureFibers();
        MeasureVisibility();
        MeasureThickness();

        std::vector<std::future<bool>> decoding;
        for (CharacterTexture& texture : textures)
            decoding.push_back(std::async(std::launch::async, [&texture, &file] { return DecodeTexture(texture, file.parent_path()); }));
        bool decoded = true;
        for (auto& result : decoding)
            decoded = result.get() && decoded;
        for (CharacterTexture& texture : textures)
            texture.image = nullptr; // the file's, freed here
        return decoded || Fail("cannot decode a texture of", file);
    }

    // Appends a draw's triangles without those of the head: from a surface around the neck up, height above the
    // ground at the back and drop lower ahead of zTo. Only whole triangles go, and what isn't joined to the lowest
    // vertex then. False if that doesn't leave a single opening.
    bool CutNeck(const CharacterDraw& draw, float height, float drop, float zFrom, float zTo, int& firstIndex, int& indexCount)
    {
        // The vertices at the same place are one: they are split where the texture coordinates are.
        std::vector<int> welded(size_t(draw.indexCount));
        std::vector<int> places; // a vertex at each
        std::map<std::array<int, 3>, int> found;
        for (int i = 0; i < draw.indexCount; ++i)
        {
            const int v = draw.baseVertex + int(indices[size_t(draw.firstIndex + i)]);
            std::array<int, 3> key;
            for (int k = 0; k < 3; ++k)
                key[size_t(k)] = int(std::lround(vertices[size_t(v)].position[k] * 1e5f));
            const auto place = found.emplace(key, int(places.size()));
            if (place.second)
                places.push_back(v);
            welded[size_t(i)] = place.first->second;
        }
        std::vector<char> removed(places.size());
        std::vector<int> groups(places.size());
        int lowest = 0;
        for (size_t i = 0; i < places.size(); ++i)
        {
            const float* p = vertices[size_t(places[i])].position;
            const float t = std::clamp((p[2] - zFrom) / (zTo - zFrom), 0.f, 1.f);
            removed[i] = p[1] > height - drop * t * t * (3.f - 2.f * t);
            groups[i] = int(i);
            if (p[1] < vertices[size_t(places[size_t(lowest)])].position[1])
                lowest = int(i);
        }
        auto group = [&](int i)
        {
            while (groups[size_t(i)] != i)
                i = groups[size_t(i)] = groups[size_t(groups[size_t(i)])];
            return i;
        };
        auto kept = [&](const int* t) { return !removed[size_t(t[0])] && !removed[size_t(t[1])] && !removed[size_t(t[2])]; };
        for (int i = 0; i + 2 < draw.indexCount; i += 3)
            if (const int* t = &welded[size_t(i)]; kept(t))
            {
                groups[size_t(group(t[1]))] = group(t[0]);
                groups[size_t(group(t[2]))] = group(t[0]);
            }

        const size_t before = indices.size();
        std::map<std::pair<int, int>, int> edges;
        for (int i = 0; i + 2 < draw.indexCount; i += 3)
        {
            const int* t = &welded[size_t(i)];
            if (!kept(t) || group(t[0]) != group(lowest) || t[0] == t[1] || t[1] == t[2] || t[2] == t[0])
                continue;
            for (int k = 0; k < 3; ++k)
            {
                indices.push_back(uint32_t(indices[size_t(draw.firstIndex + i + k)]));
                ++edges[{ t[k], t[(k + 1) % 3] }];
            }
        }
        // The opening's edges, as what was above them went around: to the character's left ahead of it.
        std::map<int, int> next;
        for (const auto& edge : edges)
            if (!edges.count({ edge.first.second, edge.first.first }) && !next.emplace(edge.first.second, edge.first.first).second)
                next.clear();
        neckRing.clear();
        size_t count = 0;
        if (!next.empty())
        {
            const int start = next.begin()->first;
            int at = start;
            do
            {
                const CharacterVertex& v = vertices[size_t(places[size_t(at)])];
                neckRing.insert(neckRing.end(), v.position, v.position + 3);
                neckRing.insert(neckRing.end(), v.normal, v.normal + 3);
                neckRing.insert(neckRing.end(), v.joints, v.joints + 4);
                neckRing.insert(neckRing.end(), v.weights, v.weights + 4);
                const auto following = next.find(at);
                if (following == next.end())
                    break;
                at = following->second;
                ++count;
            } while (at != start && count <= next.size());
        }
        if (count < 8 || count != next.size())
        {
            indices.resize(before);
            neckRing.clear();
            return false;
        }
        firstIndex = int(before);
        indexCount = int(indices.size() - before);
        ringTone = Tone(draw.material);
        return true;
    }

    // The strands of an export that has them: a ribbon each, HAIR_STATIONS pairs of vertices from the root to the tip
    // (Humanoit's src/studio/game-hair.js). Where there are more than limit, some evenly among them.
    int SampleRibbons(const CharacterDraw& draw, int limit)
    {
        constexpr uint32_t SIZE = HAIR_STATIONS * 2;
        const uint32_t* first = &indices[size_t(draw.firstIndex)];
        const uint32_t end = *std::max_element(first, first + draw.indexCount) + 1;
        if (end % SIZE != 0 || limit < 1)
            return 0;
        for (int i = 0; i + 2 < draw.indexCount; i += 3)
            if (first[i] / SIZE != first[i + 1] / SIZE || first[i] / SIZE != first[i + 2] / SIZE)
                return 0;
        const int count = int(end / SIZE);
        const int kept = std::min(count, limit);
        const CharacterMaterial& material = materials[size_t(draw.material)];
        double width = 0.0;
        for (int i = 0; i < kept; ++i)
        {
            const CharacterVertex* v = &vertices[size_t(draw.baseVertex) + size_t(int64_t(i) * count / kept) * SIZE];
            width += Distance(v[0].position, v[1].position);
            for (int j = 0; j < HAIR_STATIONS; ++j)
                for (int k = 0; k < 3; ++k)
                {
                    hairPoints.push_back(0.5f * (v[2 * j].position[k] + v[2 * j + 1].position[k]));
                    hairColors.push_back(material.factors[k] * v[2 * j].color[k]);
                }
            hairCards.push_back(0);
        }
        hairRibbons = { float(0.5 * width / kept), float(count) / float(kept), float(vertices[size_t(draw.baseVertex)].joints[0]) };
        return kept;
    }

    // Takes the hair apart into the strands its cards were made from: every card a grid, two or three vertices wide, of
    // rows from the root to the tip, its texture coordinate v the way along it. Wide cards have more strands, all of
    // them limit at most. Curved strands go through the cards' rows without the corners. Returns how many.
    int SampleHair(const CharacterDraw& draw, int limit, bool curved)
    {
        hairPoints.clear();
        hairColors.clear();
        hairCards.clear();
        hairRibbons = { 0.f, 1.f, 0.f };
        if (draw.indexCount < 3)
            return 0;
        if (materials[size_t(draw.material)].name == "Hair strands")
            return SampleRibbons(draw, limit);
        // A card's vertices follow each other: one ends where no triangle goes on.
        const uint32_t* first = &indices[size_t(draw.firstIndex)];
        const auto range = std::minmax_element(first, first + draw.indexCount);
        const uint32_t begin = *range.first;
        const uint32_t end = *range.second + 1;
        std::vector<uint32_t> reaches(end - begin);
        for (uint32_t i = begin; i < end; ++i)
            reaches[i - begin] = i;
        for (int i = 0; i + 2 < draw.indexCount; i += 3)
        {
            const auto corners = std::minmax({ first[i], first[i + 1], first[i + 2] });
            reaches[corners.first - begin] = std::max(reaches[corners.first - begin], corners.second);
        }
        struct Card
        {
            size_t first;
            int columns;
            int rows;
            float width;
        };
        std::vector<Card> cards;
        float widths = 0.f;
        for (uint32_t i = begin; i < end;)
        {
            uint32_t last = i;
            for (uint32_t k = i; k <= last; ++k)
                last = std::max(last, reaches[k - begin]);
            const CharacterVertex* v = &vertices[size_t(draw.baseVertex) + i];
            const int count = int(last - i + 1);
            int columns = 1;
            while (columns < count && std::abs(v[columns].texCoord[1] - v[0].texCoord[1]) < 1e-6f)
                ++columns;
            if ((columns == 2 || columns == 3) && count % columns == 0 && count / columns >= 2)
            {
                Card card = { size_t(draw.baseVertex) + i, columns, count / columns, 0.f };
                for (int row = 0; row < card.rows; ++row)
                    card.width = std::max(card.width, Distance(v[row * columns].position, v[(row + 1) * columns - 1].position));
                // The narrow ones, as a fringe's, have more hair to them than that when it shows as single hairs.
                if (curved)
                    card.width = std::sqrt(card.width);
                widths += card.width;
                cards.push_back(card);
            }
            i = last + 1;
        }
        if (cards.empty() || int(cards.size()) * 2 > limit || widths <= 0.f)
            return 0;
        const CharacterMaterial& material = materials[size_t(draw.material)];
        const std::array<float, 3> tone = { material.factors[0], material.factors[1], material.factors[2] };
        const float share = float(limit - int(cards.size()) * 2) / widths;
        for (size_t i = 0; i < cards.size(); ++i)
        {
            const Card& card = cards[i];
            const int strands = 2 + int(card.width * share);
            for (int strand = 0; strand < strands; ++strand)
            {
                AddStrand(&vertices[card.first], card.columns, card.rows, (float(strand) + 0.5f) / float(strands), tone, curved);
                hairCards.push_back(int(i));
            }
        }
        return int(hairCards.size());
    }

    // How far the skin is out from the scalp's middle (0, 1.61, 0.01), by longitude (SCALP_WIDTH) and latitude
    // (SCALP_HEIGHT, from below). After Humanoit's src/hair-studio/scalp-field.js, Copyright (c) 2026 Avetis Zakharyan
    // and Humanoit contributors, under the MIT License: drawn_head.ts has its text.
    static constexpr int SCALP_WIDTH = 160;
    static constexpr int SCALP_HEIGHT = 96;
    // The draw as skinned by the matrices of palette from firstJoint on, seen from the hair's, hairMatrix.
    void ScalpRadii(const CharacterDraw& draw, const float* palette, int firstJoint, int hairMatrix, float* dst) const
    {
        constexpr float PI = 3.14159265f;
        constexpr float FARTHEST = 0.2f;
        constexpr float UNIT = FARTHEST / 255.f;
        const int w = SCALP_WIDTH;
        const int h = SCALP_HEIGHT;
        std::vector<float> radii(size_t(w * h));
        float crown = 0.f;
        const float* hair = palette + size_t(hairMatrix) * 16;
        const float scale = hair[0] * hair[0] + hair[1] * hair[1] + hair[2] * hair[2];
        for (int i = 0; i + 2 < draw.indexCount; i += 3)
        {
            float v[3][3];
            float top = 0.f;
            for (int k = 0; k < 3; ++k)
            {
                const CharacterVertex& vertex = vertices[size_t(draw.baseVertex) + indices[size_t(draw.firstIndex + i + k)]];
                float world[3];
                for (int d = 0; d < 3; ++d)
                {
                    world[d] = -hair[12 + d];
                    for (int j = 0; j < 4; ++j)
                    {
                        const float* m = palette + size_t(firstJoint + vertex.joints[j]) * 16;
                        world[d] += vertex.weights[j] * (m[d] * vertex.position[0] + m[4 + d] * vertex.position[1]
                            + m[8 + d] * vertex.position[2] + m[12 + d]);
                    }
                }
                float p[3];
                for (int d = 0; d < 3; ++d)
                    p[d] = (hair[4 * d] * world[0] + hair[4 * d + 1] * world[1] + hair[4 * d + 2] * world[2]) / scale;
                const float x = p[0];
                const float y = p[1] - 1.61f;
                const float z = p[2] - 0.01f;
                v[k][0] = float(w) * (0.5f + std::atan2(x, z) / (2.f * PI)) - 0.5f;
                v[k][1] = float(h) * (0.5f + std::atan2(y, std::hypot(x, z)) / PI) - 0.5f;
                v[k][2] = std::sqrt(x * x + y * y + z * z);
                top = std::max(top, p[1]);
            }
            if (top < 1.47f)
                continue;
            crown = std::max(crown, top - 1.61f);
            const float x = v[0][0];
            const float y = v[0][1];
            float dx = v[1][0] - x;
            float ex = v[2][0] - x;
            const float dy = v[1][1] - y;
            const float ey = v[2][1] - y;
            dx -= std::round(dx / float(w)) * float(w);
            ex -= std::round(ex / float(w)) * float(w);
            const float det = dx * ey - ex * dy;
            if (std::abs(det) < 1e-8f)
                continue;
            const int lastRow = std::min(h - 1, int(std::floor(y + std::max({ 0.f, dy, ey }))));
            for (int j = std::max(0, int(std::ceil(y + std::min({ 0.f, dy, ey })))); j <= lastRow; ++j)
                for (int k = int(std::ceil(x + std::min({ 0.f, dx, ex }))); float(k) <= x + std::max({ 0.f, dx, ex }); ++k)
                {
                    const float s = ((float(k) - x) * ey - (float(j) - y) * ex) / det;
                    const float t = (dx * (float(j) - y) - dy * (float(k) - x)) / det;
                    if (s < 0.f || t < 0.f || s + t > 1.f)
                        continue;
                    float& radius = radii[size_t(j * w + (k + w) % w)];
                    radius = std::max(radius, std::min(FARTHEST, (1.f - s - t) * v[0][2] + s * v[1][2] + t * v[2][2]));
                }
        }
        for (int i = (h - 5) * w; i < h * w; ++i)
            if (radii[size_t(i)] == 0.f)
                radii[size_t(i)] = std::min(FARTHEST, crown);
        // Over the hollows, those around the ears most.
        const std::vector<float> before = radii;
        for (int j = 1; j < h - 1; ++j)
            for (int i = 0; i < w; ++i)
            {
                float& radius = radii[size_t(j * w + i)];
                if (radius == 0.f)
                    continue;
                const float azimuth = std::abs(2.f * PI * ((float(i) + 0.5f) / float(w) - 0.5f));
                const float rim = std::hypot((azimuth - PI * 0.5f) / 0.43f, ((float(j) + 0.5f) / float(h) - 0.47f) * 5.5f);
                const int spread = rim < 1.f ? 3 : 1;
                for (int y = std::max(0, j - spread); y <= std::min(h - 1, j + spread); ++y)
                    for (int x = -spread; x <= spread; ++x)
                        radius = std::max(radius, before[size_t(y * w + (i + w + x) % w)]
                            - UNIT * float(std::max(std::abs(x), std::abs(y - j))));
                const float extra = std::max(0.f, 1.f - rim * rim);
                radius = std::min(FARTHEST, radius + 5.f * UNIT * extra * extra);
            }
        std::copy(radii.begin(), radii.end(), dst);
    }

    // How far the body and its clothes, without head and arms, are out from an upright axis through the chest, by
    // longitude (TORSO_WIDTH, from behind to the character's right, front and left) and height (TORSO_HEIGHT, from
    // TORSO_LOW to TORSO_HIGH), 0 where there's nothing; then the axis' x and z. The skins' matrices follow each other in
    // palette.
    static constexpr int TORSO_WIDTH = 96;
    static constexpr int TORSO_HEIGHT = 80;
    // Finds the skirts among the clothes and has their vertices go with the hips, for the skirt to have them where they are to
    // be; false if there are none.
    bool FindSkirts()
    {
        std::vector<ClothJoint> joints;
        std::vector<size_t> firstJoint;
        for (const CharacterSkin& skin : skins)
        {
            firstJoint.push_back(joints.size());
            for (size_t j = 0; j < skin.joints.size(); ++j)
            {
                // A joint is where the inverse of its bind matrix takes the origin.
                const float* m = &skin.inverseBind[j * 16];
                const float scale = 1.f / (m[0] * m[0] + m[1] * m[1] + m[2] * m[2]);
                ClothJoint joint{ nodeNames[size_t(skin.joints[j])], {} };
                for (size_t d = 0; d < 3; ++d)
                    joint.place[d] = -(m[d * 4] * m[12] + m[d * 4 + 1] * m[13] + m[d * 4 + 2] * m[14]) * scale;
                joints.push_back(std::move(joint));
            }
        }
        std::vector<ClothPart> parts;
        std::vector<int> jointOffset(vertices.size(), 0);
        for (const CharacterDraw& draw : draws)
        {
            if (draw.skin < 0)
                continue;
            ClothPart part;
            const int offset = int(firstJoint[size_t(draw.skin)]);
            std::unordered_map<uint32_t, uint32_t> places;
            for (int i = 0; i < draw.indexCount; ++i)
            {
                const uint32_t file = uint32_t(draw.baseVertex) + indices[size_t(draw.firstIndex + i)];
                const auto [at, added] = places.try_emplace(file, uint32_t(part.vertices.size()));
                if (added)
                {
                    const CharacterVertex& v = vertices[file];
                    ClothPart::Vertex vertex{};
                    std::copy_n(v.position, 3, vertex.position.data());
                    std::copy_n(v.normal, 3, vertex.normal.data());
                    std::copy_n(v.weights, 4, vertex.weights);
                    for (int j = 0; j < 4; ++j)
                        vertex.joints[j] = offset + v.joints[j];
                    vertex.fileVertex = file;
                    jointOffset[file] = offset;
                    part.vertices.push_back(vertex);
                }
                part.indices.push_back(at->second);
            }
            parts.push_back(std::move(part));
        }
        SkirtCloth found;
        if (!found.Build(parts, joints))
            return false;
        for (const uint32_t file : found.FileVertices())
            if (int(file) >= firstMorphed && int(file) < endMorphed)
                return false; // An expression moves it.
        // The hips of the vertex's own skin.
        const std::string& hips = joints[size_t(found.HipJoint())].name;
        for (const uint32_t file : found.FileVertices())
        {
            size_t joint = size_t(jointOffset[file]);
            while (joint < joints.size() && joints[joint].name != hips)
                ++joint;
            CharacterVertex& v = vertices[file];
            std::fill_n(v.joints, 4, uint16_t(joint - size_t(jointOffset[file])));
            std::fill_n(v.weights, 4, 0.f);
            v.weights[0] = 1.f;
        }
        skirt = std::move(found);
        AddShorts(joints, firstJoint);
        return true;
    }

    // How large a texture is on a draw: the length of its coordinates a metre, by the triangles' areas.
    float TextureScale(const CharacterDraw& draw) const
    {
        double across = 0;
        double area = 0;
        for (int i = 0; i + 2 < draw.indexCount; i += 3)
        {
            const CharacterVertex* v[3];
            for (int k = 0; k < 3; ++k)
                v[k] = &vertices[size_t(draw.baseVertex) + indices[size_t(draw.firstIndex + i + k)]];
            float a[3], b[3], u[2], w[2];
            for (int k = 0; k < 3; ++k)
            {
                a[k] = v[1]->position[k] - v[0]->position[k];
                b[k] = v[2]->position[k] - v[0]->position[k];
            }
            for (int k = 0; k < 2; ++k)
            {
                u[k] = v[1]->texCoord[k] - v[0]->texCoord[k];
                w[k] = v[2]->texCoord[k] - v[0]->texCoord[k];
            }
            const float x = a[1] * b[2] - a[2] * b[1];
            const float y = a[2] * b[0] - a[0] * b[2];
            const float z = a[0] * b[1] - a[1] * b[0];
            area += std::sqrt(x * x + y * y + z * z);
            across += std::abs(u[0] * w[1] - u[1] * w[0]);
        }
        return area > 0 ? float(std::sqrt(across / area)) : 0.f;
    }

    // The draw with most of the skirts' vertices that nothing shows through, -1 if there's none.
    int SkirtDraw() const
    {
        std::vector<uint32_t> files = skirt.FileVertices();
        std::sort(files.begin(), files.end());
        int most = 0;
        int found = -1;
        for (size_t d = 0; d < draws.size(); ++d)
        {
            const CharacterMaterial& material = materials[size_t(draws[d].material)];
            if (material.alphaMode == 2 || material.factors[3] < 1.f)
                continue;
            int count = 0;
            for (int i = 0; i < draws[d].indexCount; ++i)
                count += std::binary_search(files.begin(), files.end(), uint32_t(draws[d].baseVertex) + indices[size_t(draws[d].firstIndex + i)]);
            if (count > most)
            {
                most = count;
                found = int(d);
            }
        }
        return found;
    }

    // Whether the file has trousers, leggings, shorts or a swimsuit of its own where a draw is, from where the legs meet up to a height:
    // whether nearly all of it has a garment a little further out that isn't the skirt and that nothing shows through.
    bool IsCovered(const CharacterDraw& draw, float top) const
    {
        constexpr float BEHIND = 0.004f;
        // Loose ones too.
        constexpr float AHEAD = 0.1f;
        constexpr int SAMPLES = 1000;
        using Vector = std::array<float, 3>;
        const auto minus = [](const Vector& a, const Vector& b) { return Vector{ a[0] - b[0], a[1] - b[1], a[2] - b[2] }; };
        const auto dot = [](const Vector& a, const Vector& b) { return a[0] * b[0] + a[1] * b[1] + a[2] * b[2]; };
        const auto cross = [](const Vector& a, const Vector& b)
        {
            return Vector{ a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0] };
        };
        struct Place
        {
            Vector position;
            Vector normal;
        };
        std::vector<Place> places;
        float fork = 1e9f;
        Vector low = { 1e9f, 1e9f, 1e9f };
        Vector high = { -1e9f, -1e9f, -1e9f };
        for (int i = 0; i + 2 < draw.indexCount; i += 3)
        {
            Place place{};
            for (int k = 0; k < 3; ++k)
            {
                const CharacterVertex& v = vertices[size_t(draw.baseVertex) + indices[size_t(draw.firstIndex + i + k)]];
                for (size_t c = 0; c < 3; ++c)
                {
                    place.position[c] += v.position[c] / 3.f;
                    place.normal[c] += v.normal[c];
                }
            }
            const float length = std::sqrt(dot(place.normal, place.normal));
            if (place.position[1] > top || length < 1e-6f)
                continue;
            for (size_t c = 0; c < 3; ++c)
            {
                place.normal[c] /= length;
                low[c] = std::min(low[c], place.position[c] - AHEAD);
                high[c] = std::max(high[c], place.position[c] + AHEAD);
            }
            places.push_back(place);
            if (std::abs(place.position[0]) < 0.015f && place.normal[1] < -0.7f)
                fork = std::min(fork, place.position[1]);
        }
        // How long the legs of the file's own are doesn't matter.
        if (fork < 1e9f)
            places.erase(std::remove_if(places.begin(), places.end(),
                [&](const Place& place) { return place.position[1] < fork - 0.01f; }), places.end());
        if (places.empty())
            return false;

        std::vector<uint32_t> skirts = skirt.FileVertices();
        std::sort(skirts.begin(), skirts.end());
        std::vector<std::array<Vector, 3>> triangles;
        for (const CharacterDraw& garment : draws)
        {
            const CharacterMaterial& material = materials[size_t(garment.material)];
            if (garment.skin < 0 || material.alphaMode != 0 || material.name == "Character surface")
                continue;
            for (int i = 0; i + 2 < garment.indexCount; i += 3)
            {
                std::array<Vector, 3> triangle;
                bool ofSkirt = false;
                for (size_t k = 0; k < 3; ++k)
                {
                    const uint32_t file = uint32_t(garment.baseVertex) + indices[size_t(garment.firstIndex + i) + k];
                    ofSkirt = ofSkirt || std::binary_search(skirts.begin(), skirts.end(), file);
                    std::copy_n(vertices[file].position, 3, triangle[k].data());
                }
                bool isClose = !ofSkirt;
                for (size_t c = 0; c < 3 && isClose; ++c)
                    isClose = std::max({ triangle[0][c], triangle[1][c], triangle[2][c] }) >= low[c]
                        && std::min({ triangle[0][c], triangle[1][c], triangle[2][c] }) <= high[c];
                if (isClose)
                    triangles.push_back(triangle);
            }
        }

        const size_t step = std::max<size_t>(1, places.size() / SAMPLES);
        int count = 0;
        int covered = 0;
        for (size_t p = 0; p < places.size(); p += step)
        {
            ++count;
            const Place& place = places[p];
            for (const std::array<Vector, 3>& triangle : triangles)
            {
                const Vector a = minus(triangle[1], triangle[0]);
                const Vector b = minus(triangle[2], triangle[0]);
                const Vector h = cross(place.normal, b);
                const float det = dot(a, h);
                if (std::abs(det) < 1e-12f)
                    continue;
                const Vector from = minus(place.position, triangle[0]);
                const float u = dot(from, h) / det;
                const Vector q = cross(from, a);
                const float v = dot(place.normal, q) / det;
                const float distance = dot(b, q) / det;
                if (u >= 0 && v >= 0 && u + v <= 1 && distance > -BEHIND && distance < AHEAD)
                {
                    ++covered;
                    break;
                }
            }
        }
        return float(covered) >= 0.97f * float(count);
    }

    bool shortsAdded = false;

    // Shorts for under a skirt that moves, if the file has nothing there: the skin from the waist to the top of the thighs, a
    // little further out, in the skirt's cloth, with dark hems.
    void AddShorts(const std::vector<ClothJoint>& joints, const std::vector<size_t>& firstJoint)
    {
        constexpr float THICKNESS = 0.0022f;
        const float hip = skirt.HipHeight();
        constexpr float HEM = 0.007f;
        const float low = hip - 0.1f;
        const float high = hip + 0.07f;
        // From where to where the hem of the legs and the rest go.
        const float bands[2][2] = { { low, low + HEM }, { low + HEM, high } };
        const int pattern = SkirtDraw();
        for (size_t d = 0; d < draws.size(); ++d)
        {
            const CharacterDraw body = draws[d];
            if (body.skin < 0 || materials[size_t(body.material)].name != "Character surface")
                continue;
            CharacterDraw shorts = body;
            shorts.material = int(materials.size());
            shorts.firstIndex = int(indices.size());
            shorts.baseVertex = int(vertices.size());
            shorts.indexCount = 0;
            // The pattern is as large as on the skirt.
            const float skinScale = TextureScale(body);
            const float patternScale = pattern >= 0 && skinScale > 0 ? TextureScale(draws[size_t(pattern)]) / skinScale : 1.f;
            const size_t first = firstJoint[size_t(body.skin)];
            const auto isTrunk = [&](const CharacterVertex& v)
            {
                float share = 0;
                for (int j = 0; j < 4; ++j)
                    if (v.weights[j] > 0 && SkirtCloth::IsTrunkOrLeg(joints[first + v.joints[j]].name))
                        share += v.weights[j];
                return share > 0.9f;
            };
            // A place on an edge is between two of the file's; joints and weights are the nearer one's, which are close.
            const auto between = [](const CharacterVertex& a, const CharacterVertex& b, float t)
            {
                CharacterVertex v = t < 0.5f ? a : b;
                for (int k = 0; k < 3; ++k)
                {
                    v.position[k] = a.position[k] + (b.position[k] - a.position[k]) * t;
                    v.normal[k] = a.normal[k] + (b.normal[k] - a.normal[k]) * t;
                }
                for (int k = 0; k < 2; ++k)
                    v.texCoord[k] = a.texCoord[k] + (b.texCoord[k] - a.texCoord[k]) * t;
                return v;
            };
            std::map<std::array<float, 3>, float> offsets;
            for (int i = 0; i + 2 < body.indexCount * 2; i += 3)
            {
                // Once for the hem, once for the rest.
                const int band = i / body.indexCount;
                const float* edges = bands[band];
                std::vector<CharacterVertex> corners;
                for (int k = 0; k < 3; ++k)
                    corners.push_back(vertices[size_t(body.baseVertex) + indices[size_t(body.firstIndex + i % body.indexCount + k)]]);
                if (!std::all_of(corners.begin(), corners.end(), isTrunk))
                    continue;
                for (int edge = 0; edge < 2; ++edge)
                {
                    const auto inside = [&](const CharacterVertex& v) { return (v.position[1] - edges[edge]) * (edge == 0 ? 1.f : -1.f); };
                    std::vector<CharacterVertex> cut;
                    for (size_t k = 0; k < corners.size(); ++k)
                    {
                        const CharacterVertex& a = corners[k];
                        const CharacterVertex& b = corners[(k + 1) % corners.size()];
                        if (inside(a) >= 0)
                            cut.push_back(a);
                        if ((inside(a) >= 0) != (inside(b) >= 0))
                            cut.push_back(between(a, b, inside(a) / (inside(a) - inside(b))));
                    }
                    corners = std::move(cut);
                }
                for (size_t k = 0; k < corners.size(); ++k)
                {
                    CharacterVertex v = corners[k];
                    const float length = std::sqrt(v.normal[0] * v.normal[0] + v.normal[1] * v.normal[1] + v.normal[2] * v.normal[2]);
                    const std::array<float, 3> normal = { v.normal[0] / length, v.normal[1] / length, v.normal[2] / length };
                    const std::array<float, 3> place = { v.position[0], v.position[1], v.position[2] };
                    // Thinner where the skirt is tight.
                    const auto [offset, added] = offsets.try_emplace(place, 0.f);
                    if (added)
                        offset->second = std::clamp(0.4f * skirt.Room(place, normal), 0.0002f, THICKNESS);
                    for (size_t c = 0; c < 3; ++c)
                        v.position[c] += normal[c] * offset->second;
                    std::fill_n(v.color, 4, 1.f);
                    if (band == 0 && pattern >= 0)
                        std::fill_n(v.color, 3, 0.06f);
                    for (int c = 0; c < 2; ++c)
                        v.texCoord[c] *= patternScale;
                    std::fill_n(v.shade, 4, 0.f);
                    v.shade[1] = 0.3f;
                    v.thickness = SOLID;
                    if (k > 2)
                    {
                        // A fan.
                        const uint32_t next = uint32_t(vertices.size()) - uint32_t(shorts.baseVertex);
                        const uint32_t start = indices[indices.size() - (k - 2) * 3];
                        indices.insert(indices.end(), { start, next - 1, next });
                    }
                    else
                        indices.push_back(uint32_t(vertices.size()) - uint32_t(shorts.baseVertex));
                    vertices.push_back(v);
                }
            }
            shorts.indexCount = int(indices.size()) - shorts.firstIndex;
            // A low waistband is no reason for more.
            if (shorts.indexCount > 0 && IsCovered(shorts, hip + 0.03f))
            {
                indices.resize(size_t(shorts.firstIndex));
                vertices.resize(size_t(shorts.baseVertex));
                return;
            }
            if (shorts.indexCount == 0)
                continue;
            CharacterMaterial cloth;
            if (pattern >= 0)
                cloth = materials[size_t(draws[size_t(pattern)].material)];
            else
            {
                std::fill_n(cloth.factors, 3, 0.012f);
                cloth.factors[4] = 0.f;
                cloth.factors[5] = 0.85f;
            }
            cloth.name = "Shorts";
            cloth.alphaMode = 0;
            materials.push_back(cloth);
            draws.push_back(shorts);
            shortsAdded = true;
            morphs.resize(vertices.size() * 6, 0.f);
            return;
        }
    }

    // The runs of the file's vertices that are a skirt's: the first and how many, by their order.
    std::vector<std::array<int, 2>> SkirtRanges() const
    {
        std::vector<uint32_t> sorted = skirt.FileVertices();
        std::sort(sorted.begin(), sorted.end());
        std::vector<std::array<int, 2>> ranges;
        for (const uint32_t v : sorted)
        {
            if (ranges.empty() || int(v) > ranges.back()[0] + ranges.back()[1] + 4096)
                ranges.push_back({ int(v), 0 });
            ranges.back()[1] = int(v) + 1 - ranges.back()[0];
        }
        return ranges;
    }

    // Adds the movements of FBX files (fbx_motion.h) to the clips: how many.
    int AddMotions(const char* path)
    {
        std::filesystem::path place = std::filesystem::u8path(path);
        if (place.is_relative() && !std::filesystem::exists(place))
            place = ModuleDirectory() / place;
        std::vector<std::string> problems;
        const std::vector<MotionClip> clips = LoadMotions(place.string(), { nodeNames, nodeParents, nodeOrder, nodeTransforms }, problems);
        for (const std::string& problem : problems)
            donut::log::warning("GltfCharacter: cannot use the movement %s", problem.c_str());
        for (const MotionClip& clip : clips)
        {
            CharacterAnimation animation;
            animation.name = clip.name;
            animation.duration = clip.times.back();
            const int firstTime = int(keys.size());
            keys.insert(keys.end(), clip.times.begin(), clip.times.end());
            for (const MotionTrack& track : clip.tracks)
            {
                animation.channels.push_back({ track.node, track.rotates ? 1 : 0, 0, int(clip.times.size()), firstTime, int(keys.size()) });
                keys.insert(keys.end(), track.values.begin(), track.values.end());
            }
            animations.push_back(std::move(animation));
        }
        return int(clips.size());
    }

    // The least of plane's (x, y, z, offset) values over a foot's sole and what it wears: the vertices near the floor, to the
    // character's left (0) or right (1).
    double SoleHeight(const float* palette, int side, const float* plane) const
    {
        const float sign = side == 0 ? 1.f : -1.f;
        float least = INFINITY;
        for (const CharacterDraw& draw : draws)
        {
            if (draw.skin < 0)
                continue;
            size_t firstJoint = 0;
            for (int s = 0; s < draw.skin; ++s)
                firstJoint += skins[size_t(s)].joints.size();
            for (int i = 0; i < draw.indexCount; ++i)
            {
                const CharacterVertex& v = vertices[size_t(draw.baseVertex) + indices[size_t(draw.firstIndex + i)]];
                float p[3] = {};
                for (int j = 0; j < 4; ++j)
                {
                    if (v.weights[j] == 0.f)
                        continue;
                    const float* m = palette + (firstJoint + v.joints[j]) * 16;
                    for (int d = 0; d < 3; ++d)
                        p[d] += v.weights[j] * (m[d] * v.position[0] + m[4 + d] * v.position[1] + m[8 + d] * v.position[2] + m[12 + d]);
                }
                if (p[1] < 0.143f && sign * p[0] > 0.f)
                    least = std::min(least, plane[0] * p[0] + plane[1] * p[1] + plane[2] * p[2] + plane[3]);
            }
        }
        return std::isfinite(least) ? least : 0.0;
    }

    void TorsoRadii(const float* palette, float* dst) const
    {
        constexpr float PI = 3.14159265f;
        constexpr float TORSO_LOW = 0.8f;
        constexpr float TORSO_HIGH = 1.56f;
        const int w = TORSO_WIDTH;
        const int h = TORSO_HEIGHT;
        // The joints that move on their own.
        const auto isApart = [&](int node)
        {
            for (const char* part : { "Head", "head", "Neck", "Arm", "Hand", "arm_", "hand_", "thumb_", "index_", "middle_", "ring_", "pinky_" })
                if (nodeNames[size_t(node)].find(part) != std::string::npos)
                    return true;
            return false;
        };
        std::vector<char> apartNodes;
        for (size_t node = 0; node < nodeNames.size(); ++node)
            apartNodes.push_back(isApart(int(node)) ? 1 : 0);
        std::vector<std::array<float, 3>> corners;
        int firstJoint = 0;
        for (size_t s = 0; s < skins.size(); ++s)
        {
            for (const CharacterDraw& draw : draws)
            {
                if (draw.skin != int(s))
                    continue;
                for (int i = 0; i + 2 < draw.indexCount; i += 3)
                {
                    std::array<float, 3> triangle[3];
                    float apart = 0.f;
                    for (int k = 0; k < 3; ++k)
                    {
                        const CharacterVertex& v = vertices[size_t(draw.baseVertex) + indices[size_t(draw.firstIndex + i + k)]];
                        triangle[k] = { 0.f, 0.f, 0.f };
                        for (int j = 0; j < 4; ++j)
                        {
                            if (v.weights[j] == 0.f)
                                continue;
                            const float* m = palette + size_t(firstJoint + v.joints[j]) * 16;
                            for (int d = 0; d < 3; ++d)
                                triangle[k][size_t(d)] += v.weights[j] * (m[d] * v.position[0] + m[4 + d] * v.position[1]
                                    + m[8 + d] * v.position[2] + m[12 + d]);
                            if (apartNodes[size_t(skins[s].joints[v.joints[j]])])
                                apart += v.weights[j] / 3.f;
                        }
                    }
                    const float top = std::max({ triangle[0][1], triangle[1][1], triangle[2][1] });
                    const float bottom = std::min({ triangle[0][1], triangle[1][1], triangle[2][1] });
                    if (apart < 0.5f && top >= TORSO_LOW && bottom <= TORSO_HIGH)
                        corners.insert(corners.end(), triangle, triangle + 3);
                }
            }
            firstJoint += int(skins[s].joints.size());
        }
        float low[2] = { INFINITY, INFINITY };
        float high[2] = { -INFINITY, -INFINITY };
        for (const auto& p : corners)
            if (p[1] > 1.2f && p[1] < 1.4f)
                for (int d = 0; d < 2; ++d)
                {
                    low[d] = std::min(low[d], p[size_t(d * 2)]);
                    high[d] = std::max(high[d], p[size_t(d * 2)]);
                }
        const float x0 = low[0] < high[0] ? 0.5f * (low[0] + high[0]) : 0.f;
        const float z0 = low[1] < high[1] ? 0.5f * (low[1] + high[1]) : 0.f;
        std::fill(dst, dst + w * h, 0.f);
        dst[w * h] = x0;
        dst[w * h + 1] = z0;
        for (size_t i = 0; i < corners.size(); i += 3)
        {
            // Samples of the triangle, no further apart than the cells.
            const auto& a = corners[i];
            const auto& b = corners[i + 1];
            const auto& c = corners[i + 2];
            const float longest = std::max({ Distance(a.data(), b.data()), Distance(b.data(), c.data()), Distance(c.data(), a.data()) });
            const int cuts = std::clamp(int(std::ceil(longest / 0.005f)), 1, 100);
            for (int u = 0; u <= cuts; ++u)
                for (int v = 0; u + v <= cuts; ++v)
                {
                    const float s = float(u) / float(cuts);
                    const float t = float(v) / float(cuts);
                    float p[3];
                    for (size_t d = 0; d < 3; ++d)
                        p[d] = a[d] + s * (b[d] - a[d]) + t * (c[d] - a[d]);
                    const int row = int(std::lround((p[1] - TORSO_LOW) / (TORSO_HIGH - TORSO_LOW) * float(h - 1)));
                    if (row < 0 || row >= h)
                        continue;
                    const float x = p[0] - x0;
                    const float z = p[2] - z0;
                    const int column = int(std::lround(float(w) * (0.5f + std::atan2(x, z) / (2.f * PI)) - 0.5f) + w) % w;
                    float& radius = dst[row * w + column];
                    radius = std::max(radius, std::hypot(x, z));
                }
        }
        // Without edges that hair would jump over.
        for (int pass = 0; pass < 3; ++pass)
        {
            const std::vector<float> before(dst, dst + w * h);
            for (int j = 0; j < h; ++j)
                for (int i = 0; i < w; ++i)
                {
                    float sum = 0.f;
                    for (int y = -1; y <= 1; ++y)
                        for (int x = -1; x <= 1; ++x)
                            sum += float((2 - std::abs(x)) * (2 - std::abs(y)))
                                * before[size_t(std::clamp(j + y, 0, h - 1) * w + (i + x + w) % w)];
                    dst[j * w + i] = sum / 16.f;
                }
        }
    }

private:
    static float Distance(const float* a, const float* b)
    {
        return std::sqrt((a[0] - b[0]) * (a[0] - b[0]) + (a[1] - b[1]) * (a[1] - b[1]) + (a[2] - b[2]) * (a[2] - b[2]));
    }

    // A strand of a card, across from 0 to 1.
    void AddStrand(const CharacterVertex* card, int columns, int rows, float across, const std::array<float, 3>& tone, bool curved)
    {
        const int column = std::min(int(across * float(columns - 1)), columns - 2);
        const float side = across * float(columns - 1) - float(column);
        const float from = card[0].texCoord[1];
        // A curved strand is a hair: they don't all end where the card does, whose texture fades out there.
        const float reach = curved ? 1.f - 0.2f * std::fmod(float(hairCards.size() % 4096) * 0.754878f, 1.f) : 1.f;
        const float length = (card[(rows - 1) * columns].texCoord[1] - from) * reach;
        int row = 0;
        for (int i = 0; i < HAIR_STATIONS; ++i)
        {
            // Neighbors that are cut up at the same places show it where locks cross.
            const float shift = curved && i > 0 && i < HAIR_STATIONS - 1 ? 0.8f * (std::fmod(float(hairCards.size() % 4096) * 0.618034f, 1.f) - 0.5f) : 0.f;
            const float at = from + length * (float(i) + shift) / float(HAIR_STATIONS - 1);
            while (row + 2 < rows && (card[(row + 1) * columns].texCoord[1] - at) * length < 0.f)
                ++row;
            const CharacterVertex* v = card + row * columns + column;
            const float step = v[columns].texCoord[1] - v[0].texCoord[1];
            const float t = step != 0.f ? std::clamp((at - v[0].texCoord[1]) / step, 0.f, 1.f) : 0.f;
            auto between = [&](float a, float b, float c, float d) { return (1.f - t) * (a + side * (b - a)) + t * (c + side * (d - c)); };
            for (int k = 0; k < 3; ++k)
            {
                if (curved)
                {
                    // Catmull and Rom's, by how far apart the rows are.
                    auto place = [&](int r) { const CharacterVertex* p = card + r * columns + column; return p[0].position[k] + side * (p[1].position[k] - p[0].position[k]); };
                    auto way = [&](int r) { return card[r * columns].texCoord[1]; };
                    auto slope = [&](int r)
                    {
                        const int a = std::max(r - 1, 0);
                        const int b = std::min(r + 1, rows - 1);
                        return way(b) != way(a) ? (place(b) - place(a)) / (way(b) - way(a)) * step : 0.f;
                    };
                    const float t2 = t * t;
                    const float t3 = t2 * t;
                    hairPoints.push_back((2.f * t3 - 3.f * t2 + 1.f) * place(row) + (t3 - 2.f * t2 + t) * slope(row)
                        + (3.f * t2 - 2.f * t3) * place(row + 1) + (t3 - t2) * slope(row + 1));
                }
                else
                    hairPoints.push_back(between(v[0].position[k], v[1].position[k], v[columns].position[k], v[columns + 1].position[k]));
                hairColors.push_back(tone[size_t(k)] * between(v[0].color[k], v[1].color[k], v[columns].color[k], v[columns + 1].color[k]));
            }
        }
    }
    // By the accessors of positions, texture coordinates and first expression.
    std::map<std::tuple<const void*, const void*, const void*>, int> m_BaseVertices;

    static bool Fail(const char* what, const std::filesystem::path& file)
    {
        donut::log::error("Donut_LoadGltfCharacter: %s %s", what, file.string().c_str());
        return false;
    }

    static void SetTransform(const cgltf_texture_view& view, float* dst)
    {
        if (!view.texture || !view.has_transform)
            return;
        const cgltf_texture_transform& t = view.transform;
        const float c = std::cos(t.rotation);
        const float s = std::sin(t.rotation);
        const float m[6] = { c * t.scale[0], s * t.scale[1], t.offset[0], -s * t.scale[0], c * t.scale[1], t.offset[1] };
        std::copy_n(m, 6, dst);
    }

    int AddTexture(const cgltf_texture_view& view, bool srgb)
    {
        if (!view.texture || !view.texture->image)
            return -1;
        const bool repeat = !view.texture->sampler || view.texture->sampler->wrap_s == GL_REPEAT_WRAP;
        for (size_t i = 0; i < textures.size(); ++i)
            if (textures[i].image == view.texture->image && textures[i].srgb == srgb && textures[i].repeat == repeat)
                return int(i);
        CharacterTexture texture;
        texture.image = view.texture->image;
        texture.srgb = srgb;
        texture.repeat = repeat;
        textures.push_back(std::move(texture));
        return int(textures.size() - 1);
    }

    // What the glTF extensions have of an eye, in exports with the iris' relief as a normal map (cornea.js' portableEye).
    void ReadEye(const cgltf_material& source, CharacterMaterial& material, const std::filesystem::path& folder)
    {
        if (material.name != "Cornea and iris" || material.textures[0] < 0 || material.textures[2] < 0 || !source.has_volume)
            return;
        const bool creator = source.has_ior && source.ior.ior > 1.38f;
        material.eye[3] = creator ? 2.f : 1.f;
        CharacterTexture& color = textures[size_t(material.textures[0])];
        color.flat = creator;
        color.relief = creator ? nullptr : source.normal_texture.texture->image;
        material.eye[1] = std::clamp((source.volume.thickness_factor * 1000.f - 1.05f) / 3.1f, 0.f, 1.f);
        if (source.has_clearcoat)
            material.eye[2] = std::clamp((source.clearcoat.clearcoat_factor - 0.12f) / 0.77f, 0.f, 1.f);
        // The thickness is 1 - r * r of the iris, in green: half its area altogether.
        const cgltf_texture* mask = source.volume.thickness_texture.texture;
        int width = 0;
        int height = 0;
        stbi_uc* texels = mask && mask->image ? DecodeImage(*mask->image, folder, width, height) : nullptr;
        if (!texels)
            return;
        double area = 0.0;
        for (size_t i = 0; i < size_t(width) * size_t(height); ++i)
            area += double(texels[i * 4 + 1]) / 255.0;
        stbi_image_free(texels);
        const double radius = 26.18 * std::sqrt(2.0 * area / (3.14159265 * double(width) * double(height)));
        if (radius > 3.0 && radius < 10.0)
            material.eye[0] = float(radius);
    }

    void AddMaterial(const cgltf_material& source, const std::filesystem::path& folder)
    {
        CharacterMaterial material;
        material.name = source.name ? source.name : "";
        const auto& pbr = source.pbr_metallic_roughness;
        if (source.has_pbr_metallic_roughness)
        {
            std::copy_n(pbr.base_color_factor, 4, material.factors);
            material.factors[4] = pbr.metallic_factor;
            material.factors[5] = pbr.roughness_factor;
            material.textures[0] = AddTexture(pbr.base_color_texture, true);
            material.textures[1] = AddTexture(pbr.metallic_roughness_texture, false);
            SetTransform(pbr.base_color_texture, material.transforms[0]);
            SetTransform(pbr.metallic_roughness_texture, material.transforms[1]);
        }
        material.textures[2] = AddTexture(source.normal_texture, false);
        SetTransform(source.normal_texture, material.transforms[2]);
        material.factors[6] = source.normal_texture.texture ? source.normal_texture.scale : 1.f;
        material.factors[7] = source.alpha_cutoff;
        if (source.has_anisotropy)
        {
            material.factors[8] = source.anisotropy.anisotropy_strength;
            material.factors[9] = source.anisotropy.anisotropy_rotation;
            material.textures[3] = AddTexture(source.anisotropy.anisotropy_texture, false);
            SetTransform(source.anisotropy.anisotropy_texture, material.transforms[3]);
        }
        material.alphaMode = source.alpha_mode == cgltf_alpha_mode_mask ? 1 : source.alpha_mode == cgltf_alpha_mode_blend ? 2 : 0;
        material.doubleSided = source.double_sided ? 1 : 0;
        ReadEye(source, material, folder);
        materials.push_back(std::move(material));
    }

    void LoadNodes(const cgltf_data& data)
    {
        const size_t count = data.nodes_count;
        for (size_t i = 0; i < count; ++i)
        {
            const cgltf_node& node = data.nodes[i];
            nodeNames.emplace_back(node.name ? node.name : "");
            nodeParents.push_back(node.parent ? int(node.parent - data.nodes) : -1);
            float trs[10] = { 0, 0, 0, 0, 0, 0, 1, 1, 1, 1 };
            if (node.has_matrix)
                Decompose(node.matrix, trs);
            else
            {
                if (node.has_translation)
                    std::copy_n(node.translation, 3, trs);
                if (node.has_rotation)
                    std::copy_n(node.rotation, 4, trs + 3);
                if (node.has_scale)
                    std::copy_n(node.scale, 3, trs + 7);
            }
            nodeTransforms.insert(nodeTransforms.end(), trs, trs + 10);
            if (!node.parent)
                nodeOrder.push_back(int(i));
        }
        for (size_t i = 0; i < nodeOrder.size(); ++i)
        {
            const cgltf_node& node = data.nodes[nodeOrder[i]];
            for (cgltf_size c = 0; c < node.children_count; ++c)
                nodeOrder.push_back(int(node.children[c] - data.nodes));
        }
    }

    bool AddMesh(const cgltf_data& data, const cgltf_node& node)
    {
        const std::vector<int> meshExpressions = MeshExpressions(node);
        for (cgltf_size p = 0; p < node.mesh->primitives_count; ++p)
        {
            const cgltf_primitive& primitive = node.mesh->primitives[p];
            if (primitive.type != cgltf_primitive_type_triangles)
                continue;
            if (primitive.has_draco_mesh_compression)
                return false;
            CharacterDraw draw;
            draw.node = int(&node - data.nodes);
            draw.skin = node.skin ? int(node.skin - data.skins) : -1;
            draw.material = primitive.material ? int(primitive.material - data.materials) : int(materials.size()) - 1;
            draw.baseVertex = AddVertices(primitive, node.skin != nullptr, draw.material, meshExpressions);
            if (draw.baseVertex < 0)
                return false;
            const int vertexCount = int(FindAccessor(&primitive, cgltf_attribute_type_position, 0)->count);
            draw.firstIndex = int(indices.size());
            draw.indexCount = primitive.indices ? int(primitive.indices->count) : vertexCount;
            for (int i = 0; i < draw.indexCount; ++i)
                indices.push_back(primitive.indices ? uint32_t(cgltf_accessor_read_index(primitive.indices, cgltf_size(i))) : uint32_t(i));
            if (!FindAccessor(&primitive, cgltf_attribute_type_normal, 0))
                MakeNormals(draw, vertexCount);
            draws.push_back(draw);
        }
        return true;
    }

    // The first vertex of the primitive's, shared by the primitives of the same vertices; -1 if they
    // aren't supported.
    int AddVertices(const cgltf_primitive& primitive, bool skinned, int material, const std::vector<int>& meshExpressions)
    {
        const cgltf_accessor* positions = FindAccessor(&primitive, cgltf_attribute_type_position, 0);
        if (!positions)
            return -1;
        const cgltf_accessor* normals = FindAccessor(&primitive, cgltf_attribute_type_normal, 0);
        const cgltf_accessor* tangents = FindAccessor(&primitive, cgltf_attribute_type_tangent, 0);
        const cgltf_accessor* colors = FindAccessor(&primitive, cgltf_attribute_type_color, 0);
        const cgltf_accessor* joints = skinned ? FindAccessor(&primitive, cgltf_attribute_type_joints, 0) : nullptr;
        const cgltf_accessor* weights = skinned ? FindAccessor(&primitive, cgltf_attribute_type_weights, 0) : nullptr;

        // Of Humanoit's garments. (Layer contact has the occlusion again before what's its own.)
        const cgltf_accessor* occlusion = FindOwnAccessor(&primitive, "_OCCLUSION");
        const cgltf_accessor* layers = FindOwnAccessor(&primitive, "_LAYERCONTACT");

        // One set of texture coordinates for the material: the base color's, else the normal map's.
        const cgltf_texture_view* view = nullptr;
        if (primitive.material)
        {
            view = &primitive.material->pbr_metallic_roughness.base_color_texture;
            if (!view->texture)
                view = &primitive.material->normal_texture;
        }
        int texCoordIndex = view && view->texture ? view->texcoord : 0;
        if (view && view->texture && view->has_transform && view->transform.has_texcoord)
            texCoordIndex = view->transform.texcoord;
        const cgltf_accessor* texCoords = FindAccessor(&primitive, cgltf_attribute_type_texcoord, texCoordIndex);

        // A mesh's primitives of the same accessors: once.
        const void* firstTarget = primitive.targets_count > 0 && primitive.targets[0].attributes_count > 0
            ? primitive.targets[0].attributes[0].data : nullptr;
        const auto key = std::make_tuple(static_cast<const void*>(positions), static_cast<const void*>(texCoords), firstTarget);
        if (normals)
        {
            auto found = m_BaseVertices.find(key);
            if (found != m_BaseVertices.end())
                return found->second;
        }

        const int base = int(vertices.size());
        vertices.resize(vertices.size() + positions->count);
        for (cgltf_size i = 0; i < positions->count; ++i)
        {
            CharacterVertex& v = vertices[size_t(base) + i];
            v = {};
            v.color[0] = v.color[1] = v.color[2] = v.color[3] = 1.f;
            v.weights[0] = 1.f;
            cgltf_accessor_read_float(positions, i, v.position, 3);
            if (normals)
                cgltf_accessor_read_float(normals, i, v.normal, 3);
            if (tangents)
                cgltf_accessor_read_float(tangents, i, v.tangent, 4);
            if (colors)
                cgltf_accessor_read_float(colors, i, v.color, cgltf_num_components(colors->type));
            if (texCoords)
                cgltf_accessor_read_float(texCoords, i, v.texCoord, 2);
            if (layers && layers->type == cgltf_type_vec2)
                cgltf_accessor_read_float(layers, i, v.shade, 2);
            if (occlusion && occlusion->type == cgltf_type_scalar)
                cgltf_accessor_read_float(occlusion, i, v.shade, 1);
            if (joints && weights)
            {
                cgltf_uint joint[4] = {};
                cgltf_accessor_read_uint(joints, i, joint, 4);
                cgltf_accessor_read_float(weights, i, v.weights, 4);
                const float sum = v.weights[0] + v.weights[1] + v.weights[2] + v.weights[3];
                for (int k = 0; k < 4; ++k)
                {
                    v.joints[k] = uint16_t(joint[k]);
                    v.weights[k] = sum > 0.f ? v.weights[k] / sum : (k == 0 ? 1.f : 0.f);
                }
            }
        }
        for (cgltf_size t = 0; t < primitive.targets_count && t < meshExpressions.size(); ++t)
            AddDeltas(primitive.targets[t], base, positions->count, expressions[size_t(meshExpressions[t])]);
        if (normals)
            m_BaseVertices[key] = base;
        return base;
    }

    // The expressions of a node's mesh, one a morph target: meshes share those of the same name.
    std::vector<int> MeshExpressions(const cgltf_node& node)
    {
        std::vector<int> found;
        const cgltf_mesh& mesh = *node.mesh;
        const cgltf_size count = mesh.primitives_count > 0 ? mesh.primitives[0].targets_count : 0;
        for (cgltf_size t = 0; t < count; ++t)
        {
            const std::string name = t < mesh.target_names_count && mesh.target_names[t]
                ? mesh.target_names[t] : "Morph target " + std::to_string(t + 1);
            size_t index = 0;
            while (index < expressions.size() && expressions[index].name != name)
                ++index;
            if (index == expressions.size())
            {
                expressions.emplace_back();
                expressions.back().name = name;
            }
            if (t < node.weights_count)
                expressions[index].weight = node.weights[t];
            else if (t < mesh.weights_count)
                expressions[index].weight = mesh.weights[t];
            found.push_back(int(index));
        }
        return found;
    }

    void AddDeltas(const cgltf_morph_target& target, int base, size_t count, CharacterExpression& expression)
    {
        // Exporters write what doesn't move as well: a micrometer isn't seen.
        constexpr float SMALLEST = 1e-6f;
        std::vector<float> read[2];
        for (cgltf_size a = 0; a < target.attributes_count; ++a)
        {
            const cgltf_attribute& attribute = target.attributes[a];
            if ((attribute.type != cgltf_attribute_type_position && attribute.type != cgltf_attribute_type_normal)
                || attribute.data->count != count)
                continue;
            // (Reads sparse accessors, which cgltf_accessor_read_float doesn't.)
            std::vector<float>& values = read[attribute.type == cgltf_attribute_type_normal ? 1 : 0];
            values.resize(count * 3);
            if (cgltf_accessor_unpack_floats(attribute.data, values.data(), values.size()) != values.size())
                values.clear();
        }
        for (size_t i = 0; i < count; ++i)
        {
            MorphDelta delta = { uint32_t(size_t(base) + i), {} };
            bool moves = false;
            for (int k = 0; k < 6; ++k)
            {
                const std::vector<float>& values = read[k / 3];
                delta.delta[k] = values.empty() ? 0.f : values[i * 3 + size_t(k % 3)];
                moves = moves || std::abs(delta.delta[k]) > (k < 3 ? SMALLEST : 1e-3f);
            }
            if (!moves)
                continue;
            expression.deltas.push_back(delta);
            firstMorphed = endMorphed == 0 ? int(delta.vertex) : std::min(firstMorphed, int(delta.vertex));
            endMorphed = std::max(endMorphed, int(delta.vertex) + 1);
        }
    }

public:
    EyePoint PointOf(uint32_t a, uint32_t b, uint32_t c, float s, float t) const
    {
        EyePoint point = { { a, b, c }, { 1.f - s - t, s, t }, {} };
        for (int k = 0; k < 3; ++k)
            std::copy_n(vertices[point.vertices[k]].position, 3, point.positions[k]);
        return point;
    }

    // Where the expressions have a point, in the model's own pose.
    std::array<float, 3> Place(const EyePoint& point) const
    {
        std::array<float, 3> p{};
        for (int k = 0; k < 3; ++k)
            for (int d = 0; d < 3; ++d)
                p[size_t(d)] += point.weights[k] * (point.positions[k][d] + morphs[size_t(point.vertices[k]) * 6 + size_t(d)]);
        return p;
    }

    // Finds the lids around an eye: where, seen from the front, the skin starts to cover it.
    bool FindEye(const CharacterDraw& eye, const CharacterDraw& skin)
    {
        constexpr int CELLS = 512;
        float low[3] = { INFINITY, INFINITY, INFINITY };
        float high[3] = { -INFINITY, -INFINITY, -INFINITY };
        uint32_t ends[4] = {};
        const auto vertexAt = [&](const CharacterDraw& draw, int i) { return uint32_t(draw.baseVertex) + indices[size_t(draw.firstIndex + i)]; };
        for (int i = 0; i < eye.indexCount; ++i)
        {
            const uint32_t at = vertexAt(eye, i);
            const float* p = vertices[at].position;
            for (int d = 0; d < 3; ++d)
            {
                if (p[d] < low[d])
                {
                    low[d] = p[d];
                    if (d < 2)
                        ends[d * 2] = at;
                }
                if (p[d] > high[d])
                {
                    high[d] = p[d];
                    if (d < 2)
                        ends[d * 2 + 1] = at;
                }
            }
        }
        const float middle = 0.5f * (low[0] + high[0]);
        const float cell = std::max(high[0] - low[0], high[1] - low[1]) / float(CELLS - 1);
        if (!(cell > 0.f) || low[0] * high[0] <= 0.f)
            return false;
        // The texture's scale, by the front of the ball.
        float products = 0.f, squares = 0.f, sumX = 0.f, sumU = 0.f;
        int count = 0;
        for (int pass = 0; pass < 2; ++pass)
            for (int i = 0; i < eye.indexCount; ++i)
            {
                const CharacterVertex& v = vertices[vertexAt(eye, i)];
                if (v.position[2] < 0.25f * low[2] + 0.75f * high[2])
                    continue;
                if (pass == 0)
                {
                    sumX += v.position[0];
                    sumU += v.texCoord[0];
                    ++count;
                }
                else
                {
                    const float du = v.texCoord[0] - sumU / float(count);
                    products += du * (v.position[0] - sumX / float(count));
                    squares += du * du;
                }
            }
        if (!(products > 0.f) || !(squares > 0.f))
            return false;

        const size_t cells = size_t(CELLS) * CELLS;
        std::vector<float> ball(cells, -INFINITY), lid(cells, -INFINITY);
        std::vector<int> covering(cells, -1);
        // Calls cover(cell, depth, s, t) for the cells whose middle a triangle is in front of.
        const auto rasterize = [&](const CharacterDraw& draw, int i, const auto& cover)
        {
            float p[3][3];
            for (int k = 0; k < 3; ++k)
            {
                const float* position = vertices[vertexAt(draw, i + k)].position;
                p[k][0] = (position[0] - low[0]) / cell;
                p[k][1] = (position[1] - low[1]) / cell;
                p[k][2] = position[2];
            }
            const float dx = p[1][0] - p[0][0], ex = p[2][0] - p[0][0];
            const float dy = p[1][1] - p[0][1], ey = p[2][1] - p[0][1];
            const float det = dx * ey - ex * dy;
            if (std::abs(det) < 1e-9f)
                return;
            const int left = std::max(0, int(std::ceil(std::min({ p[0][0], p[1][0], p[2][0] }))));
            const int right = std::min(CELLS - 1, int(std::floor(std::max({ p[0][0], p[1][0], p[2][0] }))));
            const int bottom = std::max(0, int(std::ceil(std::min({ p[0][1], p[1][1], p[2][1] }))));
            const int top = std::min(CELLS - 1, int(std::floor(std::max({ p[0][1], p[1][1], p[2][1] }))));
            for (int y = bottom; y <= top; ++y)
                for (int x = left; x <= right; ++x)
                {
                    const float s = ((float(x) - p[0][0]) * ey - (float(y) - p[0][1]) * ex) / det;
                    const float t = (dx * (float(y) - p[0][1]) - dy * (float(x) - p[0][0])) / det;
                    if (s >= 0.f && t >= 0.f && s + t <= 1.f)
                        cover(size_t(y) * CELLS + size_t(x), p[0][2] + s * (p[1][2] - p[0][2]) + t * (p[2][2] - p[0][2]));
                }
        };
        for (int i = 0; i + 2 < eye.indexCount; i += 3)
            rasterize(eye, i, [&](size_t at, float z) { ball[at] = std::max(ball[at], z); });
        for (int i = 0; i + 2 < skin.indexCount; i += 3)
            rasterize(skin, i, [&](size_t at, float z)
            {
                if (z > lid[at])
                {
                    lid[at] = z;
                    covering[at] = i;
                }
            });

        // The opening, column by column from the middle: the longest run of the ball that touches the last column's.
        const auto run = [&](int x, int near0, int near1, int& from, int& to)
        {
            from = 0;
            to = -1;
            for (int y = 0; y < CELLS;)
            {
                const auto isOpen = [&](int row) { const size_t at = size_t(row) * CELLS + size_t(x); return ball[at] > lid[at]; };
                if (!isOpen(y))
                {
                    ++y;
                    continue;
                }
                int end = y;
                while (end + 1 < CELLS && isOpen(end + 1))
                    ++end;
                if (end >= near0 && y <= near1 && end - y > to - from)
                {
                    from = y;
                    to = end;
                }
                y = end + 1;
            }
            return to >= from;
        };
        std::vector<int> from(size_t(CELLS), 0), to(size_t(CELLS), -1);
        const int start = int((middle - low[0]) / cell);
        if (!run(start, 0, CELLS - 1, from[size_t(start)], to[size_t(start)]))
            return false;
        int first = start, last = start;
        while (first > 0 && run(first - 1, from[size_t(first)], to[size_t(first)], from[size_t(first - 1)], to[size_t(first - 1)]))
            --first;
        while (last + 1 < CELLS && run(last + 1, from[size_t(last)], to[size_t(last)], from[size_t(last + 1)], to[size_t(last + 1)]))
            ++last;
        // An eye without lids has its own outline.
        if (first == 0 || last == CELLS - 1 || last - first < LID_STATIONS)
            return false;

        CharacterEye found;
        found.millimetre = products / squares / 26.18f;
        for (int k = 0; k < 4; ++k)
            found.poles[k] = PointOf(ends[k], ends[k], ends[k], 0.f, 0.f);
        const bool isRight = middle < 0.f;
        for (int i = 0; i < LID_STATIONS; ++i)
        {
            const float along = float(i) / float(LID_STATIONS - 1);
            const int x = int(std::lround(float(first) + float(last - first) * (isRight ? 1.f - along : along)));
            for (int side = 0; side < 2; ++side)
            {
                const int y = side == 0 ? to[size_t(x)] + 1 : from[size_t(x)] - 1;
                if (y < 0 || y >= CELLS || covering[size_t(y) * CELLS + size_t(x)] < 0)
                    return false;
                const int triangle = covering[size_t(y) * CELLS + size_t(x)];
                const uint32_t a = vertexAt(skin, triangle), b = vertexAt(skin, triangle + 1), c = vertexAt(skin, triangle + 2);
                const float* pa = vertices[a].position;
                const float* pb = vertices[b].position;
                const float* pc = vertices[c].position;
                const float px = low[0] + float(x) * cell - pa[0];
                const float py = low[1] + float(y) * cell - pa[1];
                const float dx = pb[0] - pa[0], dy = pb[1] - pa[1], ex = pc[0] - pa[0], ey = pc[1] - pa[1];
                const float det = dx * ey - ex * dy;
                found.lids[side][i] = PointOf(a, b, c, (px * ey - py * ex) / det, (dx * py - dy * px) / det);
            }
        }
        eyes[isRight ? 1 : 0] = found;
        return true;
    }

    // The ball's axes, by its ends.
    static std::array<float, 9> EyeFrame(const std::array<std::array<float, 3>, 4>& p)
    {
        std::array<float, 9> f{};
        const auto unit = [&](size_t at)
        {
            const float scale = 1.f / std::max(1e-12f, std::sqrt(f[at] * f[at] + f[at + 1] * f[at + 1] + f[at + 2] * f[at + 2]));
            for (size_t d = 0; d < 3; ++d)
                f[at + d] *= scale;
        };
        const auto cross = [&](size_t to, size_t a, size_t b)
        {
            for (size_t d = 0; d < 3; ++d)
                f[to + d] = f[a + (d + 1) % 3] * f[b + (d + 2) % 3] - f[a + (d + 2) % 3] * f[b + (d + 1) % 3];
        };
        for (size_t d = 0; d < 3; ++d)
        {
            f[d] = p[1][d] - p[0][d];
            f[3 + d] = p[3][d] - p[2][d];
        }
        unit(0);
        cross(6, 0, 3);
        unit(6);
        cross(3, 6, 0);
        return f;
    }

    void CopyEye(int index, float* dst) const
    {
        const CharacterEye& eye = eyes[size_t(index)];
        std::fill(dst, dst + 78, 0.f);
        if (eye.millimetre == 0.f)
            return;
        std::array<std::array<float, 3>, 4> rest, now;
        for (size_t k = 0; k < 4; ++k)
        {
            std::copy_n(eye.poles[k].positions[0], 3, rest[k].begin());
            now[k] = Place(eye.poles[k]);
        }
        // Where the ball's turn has taken the model's axes.
        const std::array<float, 9> before = EyeFrame(rest);
        const std::array<float, 9> after = EyeFrame(now);
        for (size_t axis = 0; axis < 3; ++axis)
            for (size_t d = 0; d < 3; ++d)
                dst[axis * 3 + d] = before[axis] * after[d] + before[3 + axis] * after[3 + d] + before[6 + axis] * after[6 + d];

        std::array<std::array<std::array<float, 2>, LID_STATIONS>, 2> line;
        for (size_t side = 0; side < 2; ++side)
            for (size_t i = 0; i < size_t(LID_STATIONS); ++i)
            {
                const std::array<float, 3> p = Place(eye.lids[side][i]);
                line[side][i] = { std::abs(p[0]), p[1] };
            }
        const float start = line[0][0][0];
        const float width = std::max(eye.millimetre, line[0][size_t(LID_STATIONS) - 1][0] - start);
        dst[9] = start;
        dst[10] = width;
        dst[11] = eye.millimetre;
        // The raster's steps are smoothed out.
        for (auto& side : line)
        {
            const auto sharp = side;
            for (size_t i = 1; i + 1 < size_t(LID_STATIONS); ++i)
                side[i][1] = 0.25f * sharp[i - 1][1] + 0.5f * sharp[i][1] + 0.25f * sharp[i + 1][1];
        }
        for (size_t side = 0; side < 2; ++side)
            for (size_t i = 0; i < size_t(LID_STATIONS); ++i)
            {
                const float x = start + width * float(i) / float(LID_STATIONS - 1);
                size_t k = 1;
                while (k + 1 < size_t(LID_STATIONS) && line[side][k][0] < x)
                    ++k;
                const float t = std::clamp((x - line[side][k - 1][0]) / std::max(1e-6f, line[side][k][0] - line[side][k - 1][0]), 0.f, 1.f);
                dst[12 + i * 2 + side] = line[side][k - 1][1] * (1.f - t) + line[side][k][1] * t;
            }
    }

    // Where the skin's points are on the chart of a face that makeup.ts paints: into their shade, in the chart's widths,
    // and into tone the mean linear color of the forehead. The files don't have the coordinates of Humanoit's own chart,
    // so this finds them by what a face has on it: the corners of the eyes, the line their lids close on (by the
    // expressions that close them), the line between the lips (across which "jawOpen" tears), and the lips' redness. The
    // rest is unrolled from the head as from a cylinder. False if there are no such eyes.
    bool PlaceMakeup(float* tone)
    {
        constexpr float CHART = 2048.f;
        constexpr float EYE_INNER = 1160.f, EYE_WIDTH = 190.f, EYE_ROW = 780.f, MOUTH_ROW = 1200.f, MOUTH_HALF = 174.f;
        const auto smooth = [](float a, float b, float x) { const float t = std::clamp((x - a) / (b - a), 0.f, 1.f); return t * t * (3.f - 2.f * t); };
        const auto mix = [](float a, float b, float t) { return a + (b - a) * t; };
        const auto isNamed = [&](const CharacterDraw& draw, const char* name) { return draw.material >= 0 && materials[size_t(draw.material)].name == name; };

        std::vector<uint32_t> skin;
        std::vector<int> materialOf(vertices.size(), -1);
        for (const CharacterDraw& draw : draws)
        {
            if (!isNamed(draw, "Character surface"))
                continue;
            for (const CharacterDraw& eye : draws)
                if (isNamed(eye, "Cornea and iris"))
                    FindEye(eye, draw);
            for (int i = 0; i < draw.indexCount; ++i)
            {
                const uint32_t at = uint32_t(draw.baseVertex) + indices[size_t(draw.firstIndex + i)];
                if (materialOf[at] < 0)
                    skin.push_back(at);
                materialOf[at] = draw.material;
            }
        }
        if (eyes[0].millimetre == 0.f || eyes[1].millimetre == 0.f)
            return false;

        // The points with the eyes closed, for the lids to be spread out, and how far an open jaw lowers them.
        std::vector<std::array<float, 3>> closed(vertices.size());
        std::vector<float> drop(vertices.size(), 0.f);
        for (size_t i = 0; i < vertices.size(); ++i)
            std::copy_n(vertices[i].position, 3, closed[i].begin());
        for (const CharacterExpression& expression : expressions)
        {
            const bool blink = expression.name == "eyeBlinkLeft" || expression.name == "eyeBlinkRight";
            const bool jaw = expression.name == "jawOpen";
            if (blink || jaw)
                for (const MorphDelta& delta : expression.deltas)
                {
                    if (jaw)
                        drop[delta.vertex] = -delta.delta[1];
                    else
                        for (size_t d = 0; d < 3; ++d)
                            closed[delta.vertex][d] += delta.delta[d];
                }
        }

        struct Eye
        {
            float inner = 0.f, width = 1.f;     // |x| of the corners
            float innerTurn = 0.f, outerTurn = 0.f; // around the head's axis
            std::array<float, LID_STATIONS> seam{};  // the height the lids meet at
            std::array<std::array<float, LID_STATIONS>, 2> edges{}, depths{}; // the open lids' heights and z
        };
        std::array<Eye, 2> lids;
        float eyeRow = 0.f, front = 0.f;
        for (size_t side = 0; side < 2; ++side)
        {
            const auto place = [&](const EyePoint& point, bool shut)
            {
                std::array<float, 3> p{};
                for (size_t k = 0; k < 3; ++k)
                    for (size_t d = 0; d < 3; ++d)
                        p[d] += point.weights[k] * (shut ? closed[point.vertices[k]][d] : point.positions[k][d]);
                return p;
            };
            Eye& eye = lids[side];
            const auto& line = eyes[side].lids;
            const std::array<float, 3> from = place(line[0][0], false), to = place(line[0][size_t(LID_STATIONS) - 1], false);
            eye.inner = std::abs(from[0]);
            eye.width = std::max(0.001f, std::abs(to[0]) - eye.inner);
            front += 0.5f * from[2];
            for (size_t l = 0; l < 2; ++l)
                for (size_t i = 0; i < size_t(LID_STATIONS); ++i)
                {
                    const std::array<float, 3> p = place(line[l][i], false);
                    eye.edges[l][i] = p[1];
                    eye.depths[l][i] = p[2];
                }
            for (size_t i = 0; i < size_t(LID_STATIONS); ++i)
                eye.seam[i] = 0.5f * (place(line[0][i], true)[1] + place(line[1][i], true)[1]);
            for (int pass = 0; pass < 4; ++pass)
            {
                const auto sharp = eye.seam;
                for (size_t i = 1; i + 1 < size_t(LID_STATIONS); ++i)
                    eye.seam[i] = 0.25f * sharp[i - 1] + 0.5f * sharp[i] + 0.25f * sharp[i + 1];
            }
            eyeRow += 0.5f * eye.seam[size_t(LID_STATIONS) / 2];
        }
        // The head's axis, and turns around it.
        const float axis = front - 0.075f * (lids[0].inner + lids[0].width) / 0.045f;
        const auto turn = [&](float x, float z) { return std::atan2(std::abs(x), z - axis); };
        float radius = 0.f;
        for (size_t side = 0; side < 2; ++side)
        {
            const EyePoint& from = eyes[side].lids[0][0];
            const EyePoint& to = eyes[side].lids[0][size_t(LID_STATIONS) - 1];
            float z[2] = {};
            for (size_t k = 0; k < 3; ++k)
            {
                z[0] += from.weights[k] * from.positions[k][2];
                z[1] += to.weights[k] * to.positions[k][2];
            }
            const float outer = lids[side].inner + lids[side].width;
            lids[side].innerTurn = turn(lids[side].inner, z[0]);
            lids[side].outerTurn = turn(outer, z[1]);
            radius += 0.5f * std::hypot(outer, z[1] - axis);
        }

        // The mouth: pairs of points at one place, of which the jaw takes only one along.
        const float eyeWidth = 0.5f * (lids[0].width + lids[1].width);
        const float unit = eyeWidth / 0.029f; // as large as a face of the size this was made with
        constexpr int COLUMNS = 41;
        const float reach = 0.036f * unit;
        std::vector<uint32_t> mouthSkin;
        for (const uint32_t at : skin)
        {
            const float* p = vertices[at].position;
            if (std::abs(p[0]) < reach && p[1] < eyeRow - 0.03f * unit && p[1] > eyeRow - 0.11f * unit && p[2] > front - 0.03f * unit)
                mouthSkin.push_back(at);
        }
        std::sort(mouthSkin.begin(), mouthSkin.end(), [&](uint32_t a, uint32_t b) { return vertices[a].position[0] < vertices[b].position[0]; });
        float farthest = 0.f;
        for (const uint32_t at : mouthSkin)
            farthest = std::max(farthest, drop[at]);
        std::vector<std::array<float, 3>> seams;
        const float touch = 0.0012f * unit;
        for (size_t i = 0; i < mouthSkin.size() && farthest > 0.f; ++i)
            for (size_t k = i + 1; k < mouthSkin.size(); ++k)
            {
                const float* a = vertices[mouthSkin[i]].position;
                const float* b = vertices[mouthSkin[k]].position;
                if (b[0] - a[0] > touch)
                    break;
                if (std::abs(drop[mouthSkin[i]] - drop[mouthSkin[k]]) > 0.1f * farthest
                    && std::hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < touch)
                    seams.push_back({ 0.5f * (a[0] + b[0]), 0.5f * (a[1] + b[1]), 0.5f * (a[2] + b[2]) });
            }
        float mouthLeft = 0.f, mouthRight = 0.f;
        for (const auto& p : seams)
        {
            mouthLeft = std::max(mouthLeft, p[0]);
            mouthRight = std::min(mouthRight, p[0]);
        }
        const bool hasMouth = mouthLeft - mouthRight > 0.025f * unit;
        if (!hasMouth)
        {
            mouthLeft = 0.026f * unit;
            mouthRight = -mouthLeft;
        }
        const float mouthMiddle = 0.5f * (mouthLeft + mouthRight);
        const float mouthHalf = 0.5f * (mouthLeft - mouthRight);
        // By columns across it: the height of the line between the lips, and how far above and below it they end.
        const auto columnX = [&](int c) { return mouthMiddle + mouthHalf * (2.f * float(c) / float(COLUMNS - 1) - 1.f); };
        std::array<float, COLUMNS> seam{}, upper{}, lower{};
        const auto soften = [&](std::array<float, COLUMNS>& values, int passes)
        {
            for (int pass = 0; pass < passes; ++pass)
            {
                const auto sharp = values;
                for (size_t c = 0; c < size_t(COLUMNS); ++c)
                    values[c] = 0.25f * sharp[c == 0 ? 0 : c - 1] + 0.5f * sharp[c] + 0.25f * sharp[std::min(c + 1, size_t(COLUMNS) - 1)];
            }
        };
        float mouthDepth = front;
        for (int c = 0; c < COLUMNS; ++c)
        {
            float nearest = -INFINITY;
            float distance = INFINITY;
            const float width = 1.5f * mouthHalf / float(COLUMNS - 1);
            for (const auto& p : seams)
            {
                const float away = std::max(0.f, std::abs(p[0] - columnX(c)) - width);
                if (away < distance || (away == distance && p[2] > nearest))
                {
                    distance = away;
                    nearest = p[2];
                    seam[size_t(c)] = p[1];
                }
            }
            if (!hasMouth)
                seam[size_t(c)] = eyeRow - 0.062f * unit;
            if (c == 0 && hasMouth)
                mouthDepth = nearest;
        }
        soften(seam, 3);

        const auto linear = [](uint8_t value)
        {
            const float c = float(value) / 255.f;
            return c <= 0.04045f ? c / 12.92f : std::pow((c + 0.055f) / 1.055f, 2.4f);
        };
        const auto colorOf = [&](uint32_t at)
        {
            const CharacterMaterial& material = materials[size_t(materialOf[at])];
            std::array<float, 3> color = { material.factors[0], material.factors[1], material.factors[2] };
            if (material.textures[0] < 0 || textures[size_t(material.textures[0])].levels.empty())
                return color;
            const CharacterTexture& texture = textures[size_t(material.textures[0])];
            const float* m = material.transforms[0];
            const float* uv = vertices[at].texCoord;
            const float u = m[0] * uv[0] + m[1] * uv[1] + m[2], v = m[3] * uv[0] + m[4] * uv[1] + m[5];
            const int x = std::clamp(int((u - std::floor(u)) * float(texture.width)), 0, texture.width - 1);
            const int y = std::clamp(int((v - std::floor(v)) * float(texture.height)), 0, texture.height - 1);
            const uint8_t* texel = &texture.levels[0][(size_t(y) * size_t(texture.width) + size_t(x)) * 4];
            for (size_t k = 0; k < 3; ++k)
                color[k] *= linear(texel[k]);
            return color;
        };

        // Humanoit's lips, on the chart: how far they reach above and below the line at a place across them, 0 to 1.
        const auto outline = [](float u, bool above)
        {
            const auto bell = [](float x) { return std::exp(-x * x); };
            return above ? 85.f * std::pow(std::max(0.f, 1.f - u * u), 0.66f) + 2.f * bell((u - 0.6f) / 0.28f) - 10.f * bell(u / 0.155f)
                         : 77.f * std::pow(std::max(0.f, 1.f - std::pow(u, 2.55f)), 0.59f);
        };
        // This face's: where they stop being redder than the skin around them.
        std::vector<std::array<float, 3>> reds; // x, height, redness
        for (const uint32_t at : mouthSkin)
            if (vertices[at].normal[2] > 0.15f && vertices[at].position[2] > mouthDepth - 0.012f * unit)
            {
                const std::array<float, 3> color = colorOf(at);
                reds.push_back({ vertices[at].position[0], vertices[at].position[1], color[0] / std::max(1e-3f, color[1]) });
            }
        for (int above = 0; above < 2; ++above)
        {
            std::array<float, COLUMNS>& heights = above ? upper : lower;
            std::vector<float> scales;
            std::array<bool, COLUMNS> known{};
            for (int c = 0; c < COLUMNS; ++c)
            {
                const float u = std::abs(2.f * float(c) / float(COLUMNS - 1) - 1.f);
                float most = 0.f, around = 0.f;
                int count = 0;
                const auto visit = [&](const auto& see)
                {
                    for (const auto& red : reds)
                        if (std::abs(red[0] - columnX(c)) < 0.0016f * unit)
                        {
                            const float height = (red[1] - seam[size_t(c)]) * (above ? 1.f : -1.f);
                            if (height > 0.f && height < 0.02f * unit)
                                see(height, red[2]);
                        }
                };
                visit([&](float height, float redness)
                {
                    if (height < 0.012f * unit)
                        most = std::max(most, redness);
                    else
                    {
                        around += redness;
                        ++count;
                    }
                });
                if (count == 0 || u > 0.85f || !hasMouth)
                    continue;
                around /= float(count);
                if (most < 1.25f * around)
                    continue;
                float height = 0.f;
                visit([&](float at, float redness)
                {
                    if (at < 0.014f * unit && redness > around + 0.2f * (most - around))
                        height = std::max(height, at);
                });
                heights[size_t(c)] = height;
                known[size_t(c)] = height > 0.f;
                if (height > 0.f)
                    scales.push_back(height / outline(u, above != 0));
            }
            float scale = (above ? 0.0075f : 0.0115f) * unit / 77.f;
            if (!scales.empty())
            {
                std::nth_element(scales.begin(), scales.begin() + std::ptrdiff_t(scales.size() / 2), scales.end());
                scale = scales[scales.size() / 2];
            }
            // What stands out from the shape is a mistake; towards the corners there is only the shape.
            for (int c = 0; c < COLUMNS; ++c)
            {
                const float u = std::abs(2.f * float(c) / float(COLUMNS - 1) - 1.f);
                const float usual = scale * outline(u, above != 0);
                heights[size_t(c)] = known[size_t(c)] ? std::clamp(heights[size_t(c)], 0.8f * usual, 1.25f * usual) : usual;
            }
            soften(heights, 2);
        }

        const float mouthRow = seam[size_t(COLUMNS) / 2];
        const float scale = (MOUTH_ROW - EYE_ROW) / std::max(0.01f, eyeRow - mouthRow);
        const float mouthTurn = turn(mouthHalf, mouthDepth);
        const auto along = [](const auto& values, float t)
        {
            const float at = std::clamp(t, 0.f, 1.f) * float(values.size() - 1);
            const size_t i = std::min(size_t(at), values.size() - 2);
            return values[i] + (values[i + 1] - values[i]) * (at - float(i));
        };
        double sum[3] = {};
        int summed = 0;
        for (const uint32_t at : skin)
        {
            const std::array<float, 3>& p = closed[at];
            const float side = p[0] < 0.f ? -1.f : 1.f;
            const Eye& eye = lids[p[0] < 0.f ? 1 : 0];
            const float a = turn(p[0], p[2]);
            const float inner = EYE_INNER - 0.5f * CHART;
            const float byEyes = a < eye.innerTurn ? inner * a / eye.innerTurn
                : a < eye.outerTurn ? inner + EYE_WIDTH * (a - eye.innerTurn) / (eye.outerTurn - eye.innerTurn)
                : inner + EYE_WIDTH + (a - eye.outerTurn) * radius * scale;
            const float byMouth = a < mouthTurn ? MOUTH_HALF * a / mouthTurn : MOUTH_HALF + (a - mouthTurn) * radius * scale;
            float x = side * mix(byMouth, byEyes, smooth(mouthRow, eyeRow, p[1]));
            // The nostrils are lower on the chart than halfway down.
            const float down = (eyeRow - p[1]) / std::max(0.01f, eyeRow - mouthRow);
            const float within = std::clamp(down, 0.f, 1.f);
            float y = EYE_ROW + (MOUTH_ROW - EYE_ROW) * (down + 0.31f * within * (1.f - within));

            // Around an eye, by its corners and the line the lids close on.
            const float t = (std::abs(p[0]) - eye.inner) / eye.width;
            const float beside = std::max(0.f, std::abs(t - 0.5f) - 0.5f) * eye.width;
            const float above = p[1] - along(eye.seam, t);
            const float byEye = p[2] > axis ? 1.f - smooth(0.55f, 1.f, std::hypot(beside / 0.022f, above / 0.028f) / unit) : 0.f;
            if (byEye > 0.f)
            {
                const float across = std::clamp(t, -0.3f, 1.6f);
                const float ends = std::clamp((30.f - EYE_WIDTH * across) / 42.f, 0.f, 1.f);
                const float tail = std::clamp((EYE_WIDTH * across - 160.f) / 100.f, 0.f, 1.f);
                const float arch = std::clamp(4.f * across * (1.f - across), 0.f, 1.f);
                // makeup.ts' lash line, and the lower lid's edge.
                const float lash = 769.f - 2.f * arch + 29.f * ends * ends + 5.f * tail;
                const float edge = std::max(lash, 791.f + 7.f * std::clamp((10.f - EYE_WIDTH * across) / 52.f + 1.f, 0.f, 1.f) - 6.f * tail);
                const float margin = 0.0004f * unit;
                // The upper lashes grow a little above where the lids meet.
                const float raised = above - 0.0008f * unit * smooth(0.f, 0.0016f * unit, above);
                const float row = mix(edge, lash, smooth(-margin, margin, above)) - raised * EYE_WIDTH / eye.width;
                x = mix(x, side * (inner + EYE_WIDTH * t), byEye);
                y = mix(y, row, byEye);
            }

            const float foldRow = y;
            // Around the mouth, by the line between the lips and where they end.
            const float m = (p[0] - mouthMiddle) / mouthHalf;
            const float over = p[1] - along(seam, 0.5f + 0.5f * m);
            const float byLips = p[2] > axis
                ? 1.f - smooth(0.6f, 1.f, std::hypot(std::max(0.f, std::abs(m) - 1.f) * mouthHalf / 0.018f, over / 0.024f) / unit) : 0.f;
            if (byLips > 0.f)
            {
                const float height = std::max(1e-5f, along(over > 0.f ? upper : lower, 0.5f + 0.5f * m));
                const float chart = outline(std::min(1.f, std::abs(m)), over > 0.f);
                const float share = std::abs(over) / height;
                // They roll in towards the line, where more of them is behind the same height.
                float rows = share < 1.f ? chart * std::pow(share, 0.75f) : chart + (std::abs(over) - height) * scale;
                // Nothing on their inside.
                rows *= smooth(-0.3f, 0.1f, vertices[at].normal[2]);
                x = mix(x, MOUTH_HALF * m, byLips);
                y = mix(y, MOUTH_ROW - (over > 0.f ? rows : -rows), byLips);
            }

            CharacterVertex& v = vertices[at];
            v.shade[0] = 0.5f + x / CHART;
            v.shade[1] = y / CHART;
            v.shade[3] = foldRow / CHART;
            // The lids' edges face each other, and what's behind them is as wet.
            v.shade[2] = 0.f;
            if (t > -0.15f && t < 1.08f && v.position[2] > axis)
            {
                const float upperEdge = along(eye.edges[0], t), lowerEdge = along(eye.edges[1], t);
                const bool isUpper = v.position[1] > 0.5f * (upperEdge + lowerEdge);
                const float away = isUpper ? v.position[1] - upperEdge : lowerEdge - v.position[1];
                const float facing = (isUpper ? -1.f : 1.f) * v.normal[1];
                const float behind = along(eye.depths[isUpper ? 0 : 1], t) - v.position[2];
                const float close = 1.f - smooth(0.0012f * unit, 0.002f * unit, away);
                const float edge = std::max(smooth(0.5f, 0.85f, facing), smooth(0.0002f * unit, 0.0009f * unit, behind));
                const float duct = (1.f - smooth(0.1f, 0.2f, t)) * smooth(-0.1f, -0.04f, t)
                    * (1.f - smooth(0.0007f * unit, 0.0014f * unit, std::abs(above)));
                v.shade[2] = std::max(close * edge, duct);
            }
            if (std::abs(x) < 300.f && y > 350.f && y < 600.f)
            {
                const std::array<float, 3> color = colorOf(at);
                for (size_t k = 0; k < 3; ++k)
                    sum[k] += color[k];
                ++summed;
            }
        }
        for (int k = 0; k < 3 && summed > 0; ++k)
            tone[k] = float(sum[k] / summed);
        donut::log::info("Makeup: a face %.1f mm from the eyes to the mouth, %.1f mm wide%s, lips %.1f and %.1f mm high",
            1000.f * (eyeRow - mouthRow), 2000.f * mouthHalf, hasMouth ? "" : " (none found)",
            1000.f * upper[size_t(COLUMNS) / 2], 1000.f * lower[size_t(COLUMNS) / 2]);
        return true;
    }

    // Gives the brows' and lashes' hairs, a ribbon of two vertices across each, half their width as tangents.
    void MeasureFibers()
    {
        for (const CharacterDraw& draw : draws)
        {
            if (draw.material < 0 || (materials[size_t(draw.material)].name != "Eyebrows" && materials[size_t(draw.material)].name != "Lashes"))
                continue;
            for (int i = 0; i < draw.indexCount; ++i)
            {
                const uint32_t at = indices[size_t(draw.firstIndex + i)];
                const uint32_t other = at ^ 1u;
                if (size_t(draw.baseVertex) + other >= vertices.size())
                    continue;
                CharacterVertex& v = vertices[size_t(draw.baseVertex) + at];
                const CharacterVertex& w = vertices[size_t(draw.baseVertex) + other];
                const bool pair = v.texCoord[1] == w.texCoord[1] && std::abs(v.texCoord[0] - w.texCoord[0]) == 1.f;
                for (int d = 0; d < 3; ++d)
                    v.tangent[d] = pair ? 0.5f * (v.position[d] - w.position[d]) : 0.f;
                v.tangent[3] = 0.f;
            }
        }
    }

    // How much of what's around them the points of a Humanoit head see, without its hair, into the skin's colors' alpha,
    // which opaque materials have no other use for: the nostrils are dark by it. The editor has it baked; the files don't.
    void MeasureVisibility()
    {
        constexpr int DIRECTIONS = 64;
        constexpr int CELLS = 768;
        constexpr float REACH = 0.14f; // metres around the eyes
        constexpr float BIAS = 0.0006f;
        const auto isNamed = [&](const CharacterDraw& draw, const char* name) { return draw.material >= 0 && materials[size_t(draw.material)].name == name; };
        float low[3] = { INFINITY, INFINITY, INFINITY };
        float high[3] = { -INFINITY, -INFINITY, -INFINITY };
        for (const CharacterDraw& draw : draws)
            if (isNamed(draw, "Cornea and iris"))
                for (int i = 0; i < draw.indexCount; ++i)
                    for (int d = 0; d < 3; ++d)
                    {
                        const float p = vertices[size_t(draw.baseVertex) + indices[size_t(draw.firstIndex + i)]].position[d];
                        low[d] = std::min(low[d], p);
                        high[d] = std::max(high[d], p);
                    }
        openness.assign(vertices.size(), 1.f);
        if (!(low[0] < high[0]))
            return;
        const float center[3] = { 0.5f * (low[0] + high[0]), 0.5f * (low[1] + high[1]) - 0.02f, high[2] - 0.05f };

        // The skin's triangles and vertices there.
        std::vector<uint32_t> headSkin;
        std::vector<char> isNear(vertices.size(), 0);
        for (const CharacterDraw& draw : draws)
        {
            if (!isNamed(draw, "Character surface") || materials[size_t(draw.material)].alphaMode != 0)
                continue;
            for (int i = 0; i + 2 < draw.indexCount; i += 3)
            {
                uint32_t t[3];
                bool inside = true;
                for (int k = 0; k < 3; ++k)
                {
                    t[k] = uint32_t(draw.baseVertex) + indices[size_t(draw.firstIndex + i + k)];
                    for (int d = 0; d < 3; ++d)
                        inside = inside && std::abs(vertices[t[k]].position[d] - center[d]) < REACH;
                }
                if (!inside)
                    continue;
                for (int k = 0; k < 3; ++k)
                {
                    headSkin.push_back(t[k]);
                    isNear[t[k]] = 1;
                }
            }
        }
        std::vector<uint32_t> points;
        for (size_t i = 0; i < vertices.size(); ++i)
            if (isNear[i])
                points.push_back(uint32_t(i));
        if (points.empty())
            return;

        // From every direction, what's nearest of the skin.
        const auto look = [&](int first, int step)
        {
            std::vector<float> seen(points.size() * 2, 0.f);
            std::vector<float> depth(size_t(CELLS) * CELLS);
            const float extent = REACH * 1.7320508f;
            const float cell = 2.f * extent / float(CELLS);
            for (int n = first; n < DIRECTIONS; n += step)
            {
                // Evenly over the sphere, along a spiral.
                const float z = 1.f - (2.f * float(n) + 1.f) / float(DIRECTIONS);
                const float turn = 2.3999632f * float(n);
                const float round = std::sqrt(1.f - z * z);
                const float to[3] = { round * std::cos(turn), round * std::sin(turn), z };
                const float side = 1.f / std::max(1e-6f, std::hypot(to[0], to[1]));
                const float right[3] = { -to[1] * side, to[0] * side, 0.f };
                const float up[3] = { to[1] * right[2] - to[2] * right[1], to[2] * right[0] - to[0] * right[2], to[0] * right[1] - to[1] * right[0] };
                const auto project = [&](const float* p, float offset, const float* normal, float* q)
                {
                    q[0] = q[1] = q[2] = 0.f;
                    for (int d = 0; d < 3; ++d)
                    {
                        const float x = p[d] - center[d] + offset * normal[d];
                        q[0] += x * right[d];
                        q[1] += x * up[d];
                        q[2] += x * to[d];
                    }
                    q[0] = (q[0] + extent) / cell;
                    q[1] = (q[1] + extent) / cell;
                };
                std::fill(depth.begin(), depth.end(), -INFINITY);
                for (size_t i = 0; i < headSkin.size(); i += 3)
                {
                    float p[3][3];
                    for (size_t k = 0; k < 3; ++k)
                        project(vertices[headSkin[i + k]].position, 0.f, vertices[headSkin[i + k]].normal, p[k]);
                    const float dx = p[1][0] - p[0][0], dy = p[1][1] - p[0][1], ex = p[2][0] - p[0][0], ey = p[2][1] - p[0][1];
                    const float det = dx * ey - ex * dy;
                    if (std::abs(det) < 1e-9f)
                        continue;
                    const int x1 = std::min(CELLS - 1, int(std::max({ p[0][0], p[1][0], p[2][0] })));
                    const int y1 = std::min(CELLS - 1, int(std::max({ p[0][1], p[1][1], p[2][1] })));
                    for (int y = std::max(0, int(std::ceil(std::min({ p[0][1], p[1][1], p[2][1] })))); y <= y1; ++y)
                        for (int x = std::max(0, int(std::ceil(std::min({ p[0][0], p[1][0], p[2][0] })))); x <= x1; ++x)
                        {
                            const float s = ((float(x) - p[0][0]) * ey - (float(y) - p[0][1]) * ex) / det;
                            const float t = (dx * (float(y) - p[0][1]) - dy * (float(x) - p[0][0])) / det;
                            if (s < 0.f || t < 0.f || s + t > 1.f)
                                continue;
                            float& nearest = depth[size_t(y) * CELLS + size_t(x)];
                            nearest = std::max(nearest, p[0][2] + s * (p[1][2] - p[0][2]) + t * (p[2][2] - p[0][2]));
                        }
                }
                for (size_t i = 0; i < points.size(); ++i)
                {
                    const CharacterVertex& v = vertices[points[i]];
                    const float cosine = v.normal[0] * to[0] + v.normal[1] * to[1] + v.normal[2] * to[2];
                    if (cosine <= 0.f)
                        continue;
                    float q[3];
                    project(v.position, BIAS, v.normal, q);
                    const int x = std::clamp(int(std::lround(q[0])), 0, CELLS - 1);
                    const int y = std::clamp(int(std::lround(q[1])), 0, CELLS - 1);
                    seen[i * 2 + 1] += cosine;
                    if (depth[size_t(y) * CELLS + size_t(x)] <= q[2] + BIAS)
                        seen[i * 2] += cosine;
                }
            }
            return seen;
        };
        const int workers = std::clamp(int(std::thread::hardware_concurrency()) / 2, 1, 8);
        std::vector<std::future<std::vector<float>>> looking;
        for (int w = 0; w < workers; ++w)
            looking.push_back(std::async(std::launch::async, look, w, workers));
        std::vector<float> seen(points.size() * 2, 0.f);
        for (auto& result : looking)
        {
            const std::vector<float> part = result.get();
            for (size_t i = 0; i < seen.size(); ++i)
                seen[i] += part[i];
        }
        for (size_t i = 0; i < points.size(); ++i)
        {
            CharacterVertex& v = vertices[points[i]];
            const float share = seen[i * 2 + 1] > 0.f ? seen[i * 2] / seen[i * 2 + 1] : 1.f;
            // The lids unfold as they close: what they hide now they won't then.
            float away = 0.f;
            for (int d = 0; d < 3; ++d)
                away = std::max(away, std::max(low[d] - v.position[d], v.position[d] - high[d]));
            const float t = std::clamp((away - 0.002f) / 0.008f, 0.f, 1.f);
            openness[points[i]] = share * t; // the eyes are behind the lids
            // An ear isn't as deep: more of the light finds its way there.
            const float aside = std::clamp((std::abs(v.position[0] - center[0]) - 0.03f) / 0.02f, 0.f, 1.f);
            v.color[3] = 1.f + (share - 1.f) * t * (1.f - 0.55f * aside);
        }
    }

    // How thin the skin's body is at each vertex, for the light that comes through ears and fingers: rays go in around the
    // normal, and out where light gets in (not in the mouth). After the thickness that Humanoit's skin takes from its data.
    void MeasureThickness()
    {
        constexpr float CELL = 0.008f;    // metres
        constexpr float REACH = SOLID * 0.001f;
        constexpr float DEPTH = 4.f;      // millimetres that let 1/e of the red light through (skinDepth)
        constexpr int AROUND = 8;
        constexpr float TILT = 0.45f;     // radians that the rays around the first one lean from it
        std::vector<uint32_t> skin;
        std::vector<char> isSkin(vertices.size(), 0);
        for (const CharacterDraw& draw : draws)
            if (draw.material >= 0 && materials[size_t(draw.material)].name == "Character surface" && materials[size_t(draw.material)].alphaMode == 0)
                for (int i = 0; i + 2 < draw.indexCount; i += 3)
                    for (int k = 0; k < 3; ++k)
                    {
                        skin.push_back(uint32_t(draw.baseVertex) + indices[size_t(draw.firstIndex + i + k)]);
                        isSkin[skin.back()] = 1;
                    }
        std::vector<uint32_t> points;
        float low[3] = { INFINITY, INFINITY, INFINITY };
        float high[3] = { -INFINITY, -INFINITY, -INFINITY };
        for (size_t i = 0; i < vertices.size(); ++i)
        {
            if (!isSkin[i])
                continue;
            points.push_back(uint32_t(i));
            for (int d = 0; d < 3; ++d)
            {
                low[d] = std::min(low[d], vertices[i].position[d]);
                high[d] = std::max(high[d], vertices[i].position[d]);
            }
        }
        // Nothing to do for a figure that isn't in metres, either.
        if (points.empty() || std::max({ high[0] - low[0], high[1] - low[1], high[2] - low[2] }) > 4.f)
            return;

        // The triangles by the cells of a grid that they touch.
        int size[3];
        for (int d = 0; d < 3; ++d)
            size[d] = int((high[d] - low[d]) / CELL) + 1;
        const auto cellOf = [&](float x, int d) { return std::clamp(int((x - low[d]) / CELL), 0, size[d] - 1); };
        const auto eachCell = [&](size_t triangle, auto&& visit)
        {
            int from[3], to[3];
            for (int d = 0; d < 3; ++d)
            {
                const float a = vertices[skin[triangle]].position[d], b = vertices[skin[triangle + 1]].position[d], c = vertices[skin[triangle + 2]].position[d];
                from[d] = cellOf(std::min({ a, b, c }), d);
                to[d] = cellOf(std::max({ a, b, c }), d);
            }
            for (int z = from[2]; z <= to[2]; ++z)
                for (int y = from[1]; y <= to[1]; ++y)
                    for (int x = from[0]; x <= to[0]; ++x)
                        visit((size_t(z) * size_t(size[1]) + size_t(y)) * size_t(size[0]) + size_t(x));
        };
        std::vector<uint32_t> starts(size_t(size[0]) * size_t(size[1]) * size_t(size[2]) + 1, 0);
        for (size_t i = 0; i < skin.size(); i += 3)
            eachCell(i, [&](size_t cell) { ++starts[cell + 1]; });
        for (size_t i = 1; i < starts.size(); ++i)
            starts[i] += starts[i - 1];
        std::vector<uint32_t> inCells(starts.back());
        std::vector<uint32_t> next(starts.begin(), starts.end() - 1);
        for (size_t i = 0; i < skin.size(); i += 3)
            eachCell(i, [&](size_t cell) { inCells[next[cell]++] = uint32_t(i); });

        // Where a ray leaves the skin: how far, and how open it is there (0 if it doesn't).
        const auto leave = [&](const float* from, const float* to, float& open)
        {
            float nearest = REACH;
            open = 0.f;
            int cell[3], step[3];
            float across[3], ahead[3];
            for (int d = 0; d < 3; ++d)
            {
                cell[d] = cellOf(from[d], d);
                step[d] = to[d] < 0.f ? -1 : 1;
                across[d] = std::abs(to[d]) > 1e-9f ? CELL / std::abs(to[d]) : INFINITY;
                const float edge = low[d] + CELL * float(cell[d] + (step[d] > 0 ? 1 : 0));
                ahead[d] = std::abs(to[d]) > 1e-9f ? std::max(0.f, (edge - from[d]) / to[d]) : INFINITY;
            }
            for (float entered = 0.f; entered <= nearest;)
            {
                const size_t at = (size_t(cell[2]) * size_t(size[1]) + size_t(cell[1])) * size_t(size[0]) + size_t(cell[0]);
                for (uint32_t i = starts[at]; i < starts[at + 1]; ++i)
                {
                    const uint32_t* t = &skin[inCells[i]];
                    const float* p = vertices[t[0]].position;
                    float a[3], b[3], o[3];
                    for (int d = 0; d < 3; ++d)
                    {
                        a[d] = vertices[t[1]].position[d] - p[d];
                        b[d] = vertices[t[2]].position[d] - p[d];
                        o[d] = from[d] - p[d];
                    }
                    const float n[3] = { a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0] };
                    const float facing = n[0] * to[0] + n[1] * to[1] + n[2] * to[2];
                    if (facing <= 1e-14f)
                        continue; // that's a way in
                    const float distance = -(n[0] * o[0] + n[1] * o[1] + n[2] * o[2]) / facing;
                    if (distance < 0.0003f || distance >= nearest)
                        continue;
                    const float q[3] = { o[1] * to[2] - o[2] * to[1], o[2] * to[0] - o[0] * to[2], o[0] * to[1] - o[1] * to[0] };
                    const float u = -(q[0] * b[0] + q[1] * b[1] + q[2] * b[2]) / facing;
                    const float v = (q[0] * a[0] + q[1] * a[1] + q[2] * a[2]) / facing;
                    if (u < 0.f || v < 0.f || u + v > 1.f)
                        continue;
                    nearest = distance;
                    open = (1.f - u - v) * openness[t[0]] + u * openness[t[1]] + v * openness[t[2]];
                }
                const int d = ahead[0] < ahead[1] ? (ahead[0] < ahead[2] ? 0 : 2) : (ahead[1] < ahead[2] ? 1 : 2);
                entered = ahead[d];
                ahead[d] += across[d];
                cell[d] += step[d];
                if (cell[d] < 0 || cell[d] >= size[d])
                    break;
            }
            return nearest;
        };
        const auto measure = [&](size_t first, size_t step)
        {
            for (size_t i = first; i < points.size(); i += step)
            {
                CharacterVertex& v = vertices[points[i]];
                const float* n = v.normal;
                const float side = std::abs(n[1]) < 0.9f ? 0.f : 1.f;
                float right[3] = { (1.f - side) * n[2], -side * n[2], side * n[1] - (1.f - side) * n[0] };
                Normalize3(right);
                const float up[3] = { n[1] * right[2] - n[2] * right[1], n[2] * right[0] - n[0] * right[2], n[0] * right[1] - n[1] * right[0] };
                float through = 0.f;
                for (int ray = 0; ray <= AROUND; ++ray)
                {
                    const float tilt = ray == 0 ? 0.f : TILT;
                    const float turn = 6.2831853f * float(ray) / float(AROUND);
                    float from[3], to[3];
                    for (int d = 0; d < 3; ++d)
                    {
                        to[d] = -std::cos(tilt) * n[d] + std::sin(tilt) * (std::cos(turn) * right[d] + std::sin(turn) * up[d]);
                        from[d] = v.position[d] - 0.0001f * n[d];
                    }
                    float open;
                    const float distance = leave(from, to, open);
                    const float t = std::clamp((open - 0.02f) / 0.08f, 0.f, 1.f);
                    through += t * t * (3.f - 2.f * t) * std::exp(-1000.f * distance * std::cos(tilt) / DEPTH);
                }
                v.thickness = std::min(SOLID, -DEPTH * std::log(through / float(AROUND + 1) + 1e-9f));
            }
        };
        const size_t workers = size_t(std::clamp(int(std::thread::hardware_concurrency()) / 2, 1, 8));
        std::vector<std::future<void>> measuring;
        for (size_t w = 0; w < workers; ++w)
            measuring.push_back(std::async(std::launch::async, measure, w, workers));
        for (auto& result : measuring)
            result.get();
    }

private:
    // Smooth normals, for a primitive without any.
    void MakeNormals(const CharacterDraw& draw, int vertexCount)
    {
        CharacterVertex* v = &vertices[size_t(draw.baseVertex)];
        for (int i = 0; i + 2 < draw.indexCount; i += 3)
        {
            const uint32_t* t = &indices[size_t(draw.firstIndex + i)];
            float a[3], b[3];
            for (int k = 0; k < 3; ++k)
            {
                a[k] = v[t[1]].position[k] - v[t[0]].position[k];
                b[k] = v[t[2]].position[k] - v[t[0]].position[k];
            }
            const float n[3] = { a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0] };
            for (int c = 0; c < 3; ++c)
                for (int k = 0; k < 3; ++k)
                    v[t[c]].normal[k] += n[k];
        }
        for (int i = 0; i < vertexCount; ++i)
            Normalize3(v[i].normal);
    }

    void AddSkin(const cgltf_data& data, const cgltf_skin& source)
    {
        CharacterSkin skin;
        for (cgltf_size j = 0; j < source.joints_count; ++j)
        {
            skin.joints.push_back(int(source.joints[j] - data.nodes));
            float matrix[16] = { 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1 };
            if (source.inverse_bind_matrices)
                cgltf_accessor_read_float(source.inverse_bind_matrices, j, matrix, 16);
            skin.inverseBind.insert(skin.inverseBind.end(), matrix, matrix + 16);
        }
        skins.push_back(std::move(skin));
    }

    void AddAnimation(const cgltf_data& data, const cgltf_animation& source)
    {
        CharacterAnimation animation;
        animation.name = source.name ? source.name : "Clip " + std::to_string(animations.size() + 1);
        for (cgltf_size i = 0; i < source.channels_count; ++i)
        {
            const cgltf_animation_channel& from = source.channels[i];
            if (from.target_node && from.target_node->mesh && from.target_path == cgltf_animation_path_type_weights)
                AddExpressionTrack(from, animation);
            if (!from.target_node || from.target_path < cgltf_animation_path_type_translation
                || from.target_path > cgltf_animation_path_type_scale || from.sampler->input->count == 0)
                continue;
            CharacterChannel channel;
            channel.node = int(from.target_node - data.nodes);
            channel.path = int(from.target_path) - int(cgltf_animation_path_type_translation);
            channel.interpolation = from.sampler->interpolation == cgltf_interpolation_type_step ? 1
                : from.sampler->interpolation == cgltf_interpolation_type_cubic_spline ? 2 : 0;
            channel.keyCount = int(from.sampler->input->count);
            channel.firstTime = int(keys.size());
            AppendFloats(*from.sampler->input, 1);
            animation.duration = std::max(animation.duration, keys.back());
            channel.firstValue = int(keys.size());
            AppendFloats(*from.sampler->output, channel.path == 1 ? 4 : 3);
            animation.channels.push_back(channel);
        }
        if (!animation.channels.empty() || !animation.expressionTracks.empty())
            animations.push_back(std::move(animation));
    }

    void AddExpressionTrack(const cgltf_animation_channel& from, CharacterAnimation& animation)
    {
        ExpressionTrack track;
        track.expressions = MeshExpressions(*from.target_node);
        track.interpolation = from.sampler->interpolation == cgltf_interpolation_type_step ? 1
            : from.sampler->interpolation == cgltf_interpolation_type_cubic_spline ? 2 : 0;
        const size_t keyCount = from.sampler->input->count;
        const size_t valueCount = keyCount * track.expressions.size() * (track.interpolation == 2 ? 3 : 1);
        track.times.resize(keyCount);
        track.values.resize(valueCount);
        if (valueCount == 0 || cgltf_accessor_unpack_floats(from.sampler->input, track.times.data(), keyCount) != keyCount
            || cgltf_accessor_unpack_floats(from.sampler->output, track.values.data(), valueCount) != valueCount)
            return;
        animation.duration = std::max(animation.duration, track.times.back());
        animation.expressionTracks.push_back(std::move(track));
    }

    // The base color, linear, a material has on average around the neck's opening.
    std::array<float, 3> Tone(int index) const
    {
        const CharacterMaterial& material = materials[size_t(index)];
        std::array<float, 3> tone = { material.factors[0], material.factors[1], material.factors[2] };
        if (material.textures[0] < 0 || textures[size_t(material.textures[0])].levels.empty())
            return tone;
        const CharacterTexture& texture = textures[size_t(material.textures[0])];
        // A blurred level.
        size_t level = 0;
        while (level + 1 < texture.levels.size() && (std::max(texture.width, texture.height) >> level) > 512)
            ++level;
        const int width = std::max(texture.width >> level, 1);
        const int height = std::max(texture.height >> level, 1);
        const float* m = material.transforms[0];
        double sum[3] = {};
        int samples = 0;
        for (const CharacterVertex& v : vertices)
        {
            if (!OnRing(v))
                continue;
            float at[2];
            for (int k = 0; k < 2; ++k)
            {
                at[k] = m[k * 3] * v.texCoord[0] + m[k * 3 + 1] * v.texCoord[1] + m[k * 3 + 2];
                at[k] -= std::floor(at[k]);
            }
            const int x = std::min(int(at[0] * float(width)), width - 1);
            const int y = std::min(int(at[1] * float(height)), height - 1);
            const uint8_t* texel = &texture.levels[level][(size_t(y) * size_t(width) + size_t(x)) * 4];
            for (int k = 0; k < 3; ++k)
            {
                const float c = float(texel[k]) / 255.f;
                sum[k] += texture.srgb ? (c <= 0.04045f ? c / 12.92f : std::pow((c + 0.055f) / 1.055f, 2.4f)) : c;
            }
            ++samples;
        }
        for (size_t k = 0; k < 3 && samples > 0; ++k)
            tone[k] *= float(sum[k] / samples);
        return tone;
    }

    bool OnRing(const CharacterVertex& v) const
    {
        for (size_t i = 0; i < neckRing.size(); i += 14)
            if (neckRing[i] == v.position[0] && neckRing[i + 1] == v.position[1] && neckRing[i + 2] == v.position[2])
                return true;
        return false;
    }

    void AppendFloats(const cgltf_accessor& accessor, int components)
    {
        const size_t first = keys.size();
        keys.resize(first + accessor.count * size_t(components));
        for (cgltf_size i = 0; i < accessor.count; ++i)
            cgltf_accessor_read_float(&accessor, i, &keys[first + i * size_t(components)], cgltf_size(components));
    }
};

extern "C"
{
    // A .glb or .gltf file, its path relative to the executable's directory or absolute. Null (after
    // logging why) on failure; free it with Donut_DestroyGltfCharacter.
    DONUT_API GltfCharacter* Donut_LoadGltfCharacter(const char* path)
    {
        auto character = std::make_unique<GltfCharacter>();
        return character->Load(path) ? character.release() : nullptr;
    }

    DONUT_API int Donut_AddGltfCharacterMotions(GltfCharacter* gltfCharacter, const char* path)
    {
        return gltfCharacter->AddMotions(path);
    }

    DONUT_API void Donut_DestroyGltfCharacter(GltfCharacter* gltfCharacter)
    {
        delete gltfCharacter;
    }

    DONUT_API int Donut_GetGltfCharacterCount(GltfCharacter* c, int what)
    {
        switch (what)
        {
        case 0: return int(c->vertices.size());
        case 1: return int(c->indices.size());
        case 2: return int(c->draws.size());
        case 3: return int(c->materials.size());
        case 4: return int(c->textures.size());
        case 5: return int(c->nodeParents.size());
        case 6: return int(c->skins.size());
        case 7: return int(c->animations.size());
        case 8: return int(c->keys.size());
        case 9: return int(c->expressions.size());
        default: return 0;
        }
    }

    DONUT_API const void* Donut_GetGltfCharacterVertices(GltfCharacter* c)
    {
        return c->vertices.data();
    }

    DONUT_API const void* Donut_GetGltfCharacterIndices(GltfCharacter* c)
    {
        return c->indices.data();
    }

    // Frees what only the upload to the GPU needs: the vertices, indices and texels.
    DONUT_API bool Donut_FindGltfCharacterSkirts(GltfCharacter* c)
    {
        return c->FindSkirts();
    }

    // How many of a GltfSkirtPart there are.
    DONUT_API int Donut_GetGltfCharacterSkirtCount(GltfCharacter* c, int part)
    {
        const SkirtCloth& s = c->skirt;
        const size_t counts[] = { s.Points().size(), s.Links().size(), s.Seams().size(), s.Layers().size(), s.Triangles().size(),
            s.Bones().size(), s.Points().size(), s.FileVertices().empty() ? 0 : c->SkirtRanges().size(), c->shortsAdded ? size_t(1) : 0 };
        return int(counts[part]);
    }

    DONUT_API void Donut_CopyGltfCharacterSkirt(GltfCharacter* c, int part, int index, float* floats, int* ints)
    {
        const SkirtCloth& s = c->skirt;
        const size_t i = size_t(index);
        switch (part)
        {
        case 0:
            floats[0] = s.Points()[i].freedom;
            floats[1] = s.Points()[i].reach;
            ints[0] = s.Points()[i].anchor;
            break;
        case 1:
            floats[0] = s.Links()[i].length;
            floats[1] = s.Links()[i].stiffness;
            ints[0] = s.Links()[i].a;
            ints[1] = s.Links()[i].b;
            break;
        case 2:
            floats[0] = s.Seams()[i].place.height;
            ints[0] = s.Seams()[i].point;
            std::copy(s.Seams()[i].place.weights.begin(), s.Seams()[i].place.weights.end(), floats + 1);
            std::copy(s.Seams()[i].place.points.begin(), s.Seams()[i].place.points.end(), ints + 1);
            break;
        case 3:
            floats[0] = s.Layers()[i].side;
            ints[0] = s.Layers()[i].point;
            ints[1] = s.Layers()[i].other;
            break;
        case 4:
            std::copy(s.Triangles()[i].begin(), s.Triangles()[i].end(), ints);
            break;
        case 5:
        {
            const SkirtCloth::Bone& bone = s.Bones()[i];
            float* dst = floats;
            for (const auto* v : { &bone.origin, &bone.axis, &bone.side, &bone.front })
                dst = std::copy(v->begin(), v->end(), dst);
            *dst++ = bone.low;
            *dst++ = bone.high;
            std::copy(bone.radii.begin(), bone.radii.end(), dst);
            ints[0] = bone.joint;
            break;
        }
        case 6:
            std::copy_n(&s.Gaps()[i * s.Bones().size()], s.Bones().size(), floats);
            break;
        default:
        {
            const auto range = c->SkirtRanges()[i];
            std::copy(range.begin(), range.end(), ints);
        }
        }
    }

    DONUT_API void Donut_CopyGltfCharacterSkirtTargets(GltfCharacter* c, const float* palette, float* dst)
    {
        c->skirt.Targets(palette, dst);
    }

    DONUT_API void Donut_DeformGltfCharacterSkirt(GltfCharacter* c, const float* palette, const float* points, double amount)
    {
        c->skirt.Deform(palette, points, float(amount), c->morphs.data());
    }

    DONUT_API void Donut_ReleaseGltfCharacterUploads(GltfCharacter* c)
    {
        std::vector<CharacterVertex>().swap(c->vertices);
        std::vector<uint32_t>().swap(c->indices);
        std::vector<CharacterTexture>().swap(c->textures);
    }

    DONUT_API const char* Donut_GetGltfCharacterExpressionName(GltfCharacter* c, int expression)
    {
        return c->expressions[size_t(expression)].name.c_str();
    }

    DONUT_API void Donut_CopyGltfCharacterExpressionWeights(GltfCharacter* c, float* weights)
    {
        for (size_t i = 0; i < c->expressions.size(); ++i)
            weights[i] = c->expressions[i].weight;
    }

    // Overwrites the weights an animation has keys for with its at a time in seconds.
    DONUT_API void Donut_SampleGltfCharacterExpressions(GltfCharacter* c, int animation, double time, float* weights)
    {
        for (const ExpressionTrack& track : c->animations[size_t(animation)].expressionTracks)
        {
            const size_t count = track.expressions.size();
            const size_t next = size_t(std::upper_bound(track.times.begin(), track.times.end(), float(time)) - track.times.begin());
            const size_t a = next > 0 ? next - 1 : 0;
            const size_t b = std::min(next, track.times.size() - 1);
            const float span = track.times[b] - track.times[a];
            const float t = span > 0.f && track.interpolation != 1 ? std::clamp((float(time) - track.times[a]) / span, 0.f, 1.f) : 0.f;
            for (size_t i = 0; i < count; ++i)
            {
                float value;
                if (track.interpolation == 2)
                {
                    // A key: in tangents, values, out tangents.
                    const float* from = &track.values[a * count * 3 + i];
                    const float* to = &track.values[b * count * 3 + i];
                    const float t2 = t * t;
                    const float t3 = t2 * t;
                    value = (2 * t3 - 3 * t2 + 1) * from[count] + (t3 - 2 * t2 + t) * span * from[count * 2]
                        + (3 * t2 - 2 * t3) * to[count] + (t3 - t2) * span * to[0];
                }
                else
                    value = track.values[a * count + i] * (1 - t) + track.values[b * count + i] * t;
                weights[track.expressions[i]] = value;
            }
        }
    }

    // Blends the expressions by their weights; false if they are the last blend's.
    DONUT_API bool Donut_BlendGltfCharacterExpressions(GltfCharacter* c, const float* weights)
    {
        if (std::equal(c->blendedWeights.begin(), c->blendedWeights.end(), weights))
            return false;
        std::fill(c->morphs.begin() + size_t(c->firstMorphed) * 6, c->morphs.begin() + size_t(c->endMorphed) * 6, 0.f);
        for (size_t e = 0; e < c->expressions.size(); ++e)
        {
            const float weight = c->blendedWeights[e] = weights[e];
            if (weight == 0.f)
                continue;
            for (const MorphDelta& delta : c->expressions[e].deltas)
            {
                float* dst = &c->morphs[size_t(delta.vertex) * 6];
                for (int k = 0; k < 6; ++k)
                    dst[k] += delta.delta[k] * weight;
            }
        }
        return true;
    }

    // 2 ints into dst: the first vertex an expression moves, and how many there are from it to the last.
    DONUT_API void Donut_CopyGltfCharacterMorphRange(GltfCharacter* c, int* dst)
    {
        dst[0] = c->firstMorphed;
        dst[1] = c->endMorphed - c->firstMorphed;
    }

    // What the blend adds to the vertices from firstVertex on: 6 floats each, position and normal.
    DONUT_API const void* Donut_GetGltfCharacterMorphs(GltfCharacter* c, int firstVertex)
    {
        return c->morphs.data() + size_t(firstVertex) * 6;
    }

    DONUT_API void Donut_CopyGltfCharacterDraw(GltfCharacter* c, int draw, int* dst)
    {
        const CharacterDraw& d = c->draws[size_t(draw)];
        const int values[6] = { d.node, d.skin, d.material, d.firstIndex, d.indexCount, d.baseVertex };
        std::copy_n(values, 6, dst);
    }

    // The box around a draw's vertices as skinned by the matrices of the palette from firstJoint on.
    DONUT_API void Donut_CopyGltfCharacterDrawBounds(GltfCharacter* c, int draw, const float* palette, int firstJoint, float* dst)
    {
        const CharacterDraw& d = c->draws[size_t(draw)];
        for (int k = 0; k < 3; ++k)
        {
            dst[k] = INFINITY;
            dst[3 + k] = -INFINITY;
        }
        for (int i = 0; i < d.indexCount; ++i)
        {
            const CharacterVertex& v = c->vertices[size_t(d.baseVertex) + c->indices[size_t(d.firstIndex + i)]];
            for (int k = 0; k < 3; ++k)
            {
                float p = 0.f;
                for (int j = 0; j < 4; ++j)
                {
                    const float* m = palette + size_t(firstJoint + v.joints[j]) * 16;
                    p += v.weights[j] * (m[k] * v.position[0] + m[4 + k] * v.position[1] + m[8 + k] * v.position[2] + m[12 + k]);
                }
                dst[k] = std::min(dst[k], p);
                dst[3 + k] = std::max(dst[3 + k], p);
            }
        }
    }

    DONUT_API bool Donut_CutGltfCharacterNeck(GltfCharacter* c, int draw, const float* cut, int* dst, float* tone)
    {
        const CharacterDraw d = c->draws[size_t(draw)];
        if (!c->CutNeck(d, cut[0], cut[1], cut[2], cut[3], dst[0], dst[1]))
            return false;
        dst[2] = int(c->neckRing.size() / 14);
        std::copy(c->ringTone.begin(), c->ringTone.end(), tone);
        return true;
    }

    DONUT_API void Donut_CopyGltfCharacterNeckRing(GltfCharacter* c, float* dst)
    {
        std::copy(c->neckRing.begin(), c->neckRing.end(), dst);
    }

    DONUT_API int Donut_SampleGltfCharacterHair(GltfCharacter* c, int draw, int limit, bool curved)
    {
        return c->SampleHair(c->draws[size_t(draw)], limit, curved);
    }

    DONUT_API void Donut_CopyGltfCharacterHair(GltfCharacter* c, float* points, float* colors, int* cards)
    {
        std::copy(c->hairPoints.begin(), c->hairPoints.end(), points);
        std::copy(c->hairColors.begin(), c->hairColors.end(), colors);
        std::copy(c->hairCards.begin(), c->hairCards.end(), cards);
    }

    DONUT_API void Donut_CopyGltfCharacterRibbons(GltfCharacter* c, float* dst)
    {
        std::copy(c->hairRibbons.begin(), c->hairRibbons.end(), dst);
    }

    DONUT_API void Donut_CopyGltfCharacterScalp(GltfCharacter* c, int draw, const float* palette, int firstJoint, int hairMatrix, float* dst)
    {
        c->ScalpRadii(c->draws[size_t(draw)], palette, firstJoint, hairMatrix, dst);
    }

    DONUT_API int Donut_HasRtxcrHair()
    {
#ifdef HUMANOIT_WITH_RTXCR
        return 1;
#else
        return 0;
#endif
    }

    DONUT_API void Donut_CopyGltfCharacterTorso(GltfCharacter* c, const float* palette, float* dst)
    {
        c->TorsoRadii(palette, dst);
    }

    DONUT_API double Donut_GetGltfCharacterSoleHeight(GltfCharacter* c, const float* palette, int side, const float* plane)
    {
        return c->SoleHeight(palette, side, plane);
    }

    DONUT_API bool Donut_FindGltfCharacterEye(GltfCharacter* c, int eyeDraw, int skinDraw)
    {
        return c->FindEye(c->draws[size_t(eyeDraw)], c->draws[size_t(skinDraw)]);
    }

    DONUT_API bool Donut_PlaceGltfCharacterMakeup(GltfCharacter* c, float* tone)
    {
        return c->PlaceMakeup(tone);
    }

    DONUT_API void Donut_CopyGltfCharacterEye(GltfCharacter* c, int eye, float* dst)
    {
        c->CopyEye(eye, dst);
    }

    DONUT_API const char* Donut_GetGltfCharacterMaterialName(GltfCharacter* c, int material)
    {
        return c->materials[size_t(material)].name.c_str();
    }

    DONUT_API void Donut_CopyGltfCharacterMaterial(GltfCharacter* c, int material, float* factors, int* state)
    {
        const CharacterMaterial& m = c->materials[size_t(material)];
        std::copy_n(m.factors, 10, factors);
        std::copy_n(&m.transforms[0][0], 24, factors + 10);
        std::copy_n(m.eye, 4, factors + 34);
        state[0] = m.alphaMode;
        state[1] = m.doubleSided;
        std::copy_n(m.textures, 4, state + 2);
    }

    DONUT_API void Donut_CopyGltfCharacterTexture(GltfCharacter* c, int texture, int* dst)
    {
        const CharacterTexture& t = c->textures[size_t(texture)];
        const int values[5] = { t.width, t.height, int(t.levels.size()), t.srgb ? 1 : 0, t.repeat ? 1 : 0 };
        std::copy_n(values, 5, dst);
    }

    DONUT_API const void* Donut_GetGltfCharacterTextureLevel(GltfCharacter* c, int texture, int level)
    {
        return c->textures[size_t(texture)].levels[size_t(level)].data();
    }

    DONUT_API const char* Donut_GetGltfCharacterNodeName(GltfCharacter* c, int node)
    {
        return c->nodeNames[size_t(node)].c_str();
    }

    DONUT_API void Donut_CopyGltfCharacterNodes(GltfCharacter* c, int* parents, int* order, float* transforms)
    {
        std::copy(c->nodeParents.begin(), c->nodeParents.end(), parents);
        std::copy(c->nodeOrder.begin(), c->nodeOrder.end(), order);
        std::copy(c->nodeTransforms.begin(), c->nodeTransforms.end(), transforms);
    }

    DONUT_API int Donut_GetGltfCharacterSkinJointCount(GltfCharacter* c, int skin)
    {
        return int(c->skins[size_t(skin)].joints.size());
    }

    DONUT_API void Donut_CopyGltfCharacterSkin(GltfCharacter* c, int skin, int* joints, float* inverseBind)
    {
        const CharacterSkin& s = c->skins[size_t(skin)];
        std::copy(s.joints.begin(), s.joints.end(), joints);
        std::copy(s.inverseBind.begin(), s.inverseBind.end(), inverseBind);
    }

    DONUT_API const char* Donut_GetGltfCharacterAnimationName(GltfCharacter* c, int animation)
    {
        return c->animations[size_t(animation)].name.c_str();
    }

    DONUT_API double Donut_GetGltfCharacterAnimationDuration(GltfCharacter* c, int animation)
    {
        return c->animations[size_t(animation)].duration;
    }

    DONUT_API int Donut_GetGltfCharacterAnimationChannelCount(GltfCharacter* c, int animation)
    {
        return int(c->animations[size_t(animation)].channels.size());
    }

    DONUT_API void Donut_CopyGltfCharacterAnimationChannel(GltfCharacter* c, int animation, int channel, int* dst)
    {
        const CharacterChannel& ch = c->animations[size_t(animation)].channels[size_t(channel)];
        const int values[6] = { ch.node, ch.path, ch.interpolation, ch.keyCount, ch.firstTime, ch.firstValue };
        std::copy_n(values, 6, dst);
    }

    DONUT_API void Donut_CopyGltfCharacterKeys(GltfCharacter* c, float* dst)
    {
        std::copy(c->keys.begin(), c->keys.end(), dst);
    }
}
