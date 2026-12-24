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

namespace
{
    // shaders/humanoit_viewer.hlsl's vertex (88 bytes). A mesh without a skin has joint 0 at full
    // weight: its draw's palette entry is its node's transform.
    struct CharacterVertex
    {
        float position[3];
        float normal[3];
        float tangent[4]; // w 0: none in the file
        float texCoord[2];
        float color[4];
        uint16_t joints[4];
        float weights[4];
    };
    static_assert(sizeof(CharacterVertex) == 88, "the input layout of humanoit_viewer.ts");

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
    };

    // A texture as a material uses it: the same image in sRGB (base colors) and in linear is two.
    struct CharacterTexture
    {
        const cgltf_image* image = nullptr;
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

    // Decodes the image and makes its levels down to 1 x 1, each texel the average of the four over it:
    // of their linear values for sRGB, their colors weighted by their alpha (a cutout's edge doesn't
    // take the color of what isn't there). Returns false if it can't be decoded.
    bool DecodeTexture(CharacterTexture& texture, const std::filesystem::path& folder)
    {
        int channels = 0;
        stbi_uc* pixels = nullptr;
        const cgltf_image& image = *texture.image;
        if (image.buffer_view)
        {
            const uint8_t* bytes = cgltf_buffer_view_data(image.buffer_view);
            if (bytes)
                pixels = stbi_load_from_memory(bytes, int(image.buffer_view->size), &texture.width, &texture.height, &channels, 4);
        }
        else if (image.uri && strncmp(image.uri, "data:", 5) != 0)
        {
            std::string uri = image.uri;
            uri.resize(cgltf_decode_uri(uri.data()));
            pixels = stbi_load((folder / std::filesystem::u8path(uri)).string().c_str(), &texture.width, &texture.height, &channels, 4);
        }
        if (!pixels)
            return false;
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
            AddMaterial(data->materials[i]);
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

    // Takes the hair apart into the strands its cards were made from: every card a grid, two or three vertices wide, of
    // rows from the root to the tip, its texture coordinate v the way along it. Wide cards have more strands, all of
    // them limit at most. Curved strands go through the cards' rows without the corners. Returns how many.
    int SampleHair(const CharacterDraw& draw, int limit, bool curved)
    {
        hairPoints.clear();
        hairColors.clear();
        hairCards.clear();
        if (draw.indexCount < 3)
            return 0;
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

    void AddMaterial(const cgltf_material& source)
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

    DONUT_API void Donut_CopyGltfCharacterScalp(GltfCharacter* c, int draw, const float* palette, int firstJoint, int hairMatrix, float* dst)
    {
        c->ScalpRadii(c->draws[size_t(draw)], palette, firstJoint, hairMatrix, dst);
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
