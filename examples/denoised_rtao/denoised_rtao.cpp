// C++ helpers of the denoised_rtao example (DirectX-Graphics-Samples'
// D3D12RaytracingRealTimeDenoisedAmbientOcclusion): its PBRT scenes, loaded with the sample's own
// parser (examples/denoised_rtao/pbrt, based on DuosRenderer) into the sample's vertex
// layout, and images decoded with WIC.
//
// Copyright (c) Microsoft. All rights reserved.
// This code is licensed under the MIT License (MIT).

#include "pbrt/pbrt_stdafx.h"
#include "pbrt/PBRTParser.h"

#include <cstdio>
#include <cstring>
#include <wincodec.h>

#include "../../core/donut_api.h"

#pragma comment(lib, "windowscodecs.lib")
#pragma comment(lib, "ole32.lib")

namespace
{
    // The sample's PrimitiveMaterialBuffer (RaytracingHlslCompat.h): 96 bytes.
    struct PrimitiveMaterialBuffer
    {
        XMFLOAT3 Kd;
        XMFLOAT3 Ks;
        XMFLOAT3 Kr;
        XMFLOAT3 Kt;
        XMFLOAT3 opacity;
        XMFLOAT3 eta;
        float roughness;
        BOOL hasDiffuseTexture;
        BOOL hasNormalTexture;
        BOOL hasPerVertexTangents;
        MaterialType::Type type;
        float padding;
    };
    static_assert(sizeof(PrimitiveMaterialBuffer) == 96, "PrimitiveMaterialBuffer layout");

    // The sample's VertexPositionNormalTextureTangent: 44 bytes.
    struct VertexPositionNormalTextureTangent
    {
        XMFLOAT3 position;
        XMFLOAT3 normal;
        XMFLOAT2 textureCoordinate;
        XMFLOAT3 tangent;
    };
    static_assert(sizeof(VertexPositionNormalTextureTangent) == 44, "VertexPositionNormalTextureTangent layout");

    // A loaded scene's meshes with vertices and indices (Scene::LoadPBRTScene skips the others),
    // as Scene::LoadPBRTScene makes their buffers and material.
    struct PbrtMesh
    {
        std::vector<VertexPositionNormalTextureTangent> vertices;
        std::vector<UINT> indices;
        PrimitiveMaterialBuffer material;
        std::string diffuseTexture;
        std::string normalTexture;
    };

    struct PbrtScene
    {
        std::vector<PbrtMesh> meshes;
    };
}

extern "C"
{
    // Loads a PBRT scene (the subset of the format the sample's scenes use: shapes in PLY files,
    // named materials, image map textures, transforms) with the sample's parser, as
    // Scene::LoadPBRTScene does: the meshes with vertices and indices, their positions and normals
    // transformed by their transform, their materials as PrimitiveMaterialBuffer. Null (after
    // printing why) on failure; free it with Donut_DestroyPbrtScene.
    DONUT_API PbrtScene* Donut_LoadPbrtScene(const char* path)
    {
        SceneParser::Scene pbrtScene;
        // The parser finds the PLY files next to the scene by the last backslash.
        std::string scenePath = path;
        std::replace(scenePath.begin(), scenePath.end(), '/', '\\');
        // The parser only asserts on a missing file (and parses an empty scene).
        if (!std::ifstream(scenePath).good())
        {
            fprintf(stderr, "Donut_LoadPbrtScene: cannot open %s\n", path);
            return nullptr;
        }
        try
        {
            PBRTParser::PBRTParser().Parse(scenePath, pbrtScene);
        }
        catch (const std::exception& e)
        {
            fprintf(stderr, "Donut_LoadPbrtScene: cannot load %s (%s)\n", path, e.what());
            return nullptr;
        }
        catch (...)
        {
            fprintf(stderr, "Donut_LoadPbrtScene: cannot load %s\n", path);
            return nullptr;
        }

        auto* scene = new PbrtScene();
        for (auto& mesh : pbrtScene.m_Meshes)
        {
            if (mesh.m_VertexBuffer.size() == 0 || mesh.m_IndexBuffer.size() == 0)
            {
                continue;
            }
            PbrtMesh out;
            out.indices.assign(mesh.m_IndexBuffer.begin(), mesh.m_IndexBuffer.end());
            out.vertices.reserve(mesh.m_VertexBuffer.size());
            for (auto& parseVertex : mesh.m_VertexBuffer)
            {
                VertexPositionNormalTextureTangent vertex;

                // Apply the initial transform to VB attributes.
                XMStoreFloat3(&vertex.normal, XMVector3TransformNormal(parseVertex.Normal.GetXMVECTOR(), mesh.m_transform));
                XMStoreFloat3(&vertex.position, XMVector3TransformCoord(parseVertex.Position.GetXMVECTOR(), mesh.m_transform));

                vertex.tangent = parseVertex.Tangent.xmFloat3;
                vertex.textureCoordinate = parseVertex.UV.xmFloat2;
                out.vertices.push_back(vertex);
            }

            PrimitiveMaterialBuffer& cb = out.material;
            cb.Kd = mesh.m_pMaterial->m_Kd.xmFloat3;
            cb.Ks = mesh.m_pMaterial->m_Ks.xmFloat3;
            cb.Kr = mesh.m_pMaterial->m_Kr.xmFloat3;
            cb.Kt = mesh.m_pMaterial->m_Kt.xmFloat3;
            cb.opacity = mesh.m_pMaterial->m_Opacity.xmFloat3;
            cb.eta = mesh.m_pMaterial->m_Eta.xmFloat3;
            cb.roughness = mesh.m_pMaterial->m_Roughness;
            cb.hasDiffuseTexture = !mesh.m_pMaterial->m_DiffuseTextureFilename.empty();
            cb.hasNormalTexture = !mesh.m_pMaterial->m_NormalMapTextureFilename.empty();
            cb.hasPerVertexTangents = true;
            cb.type = mesh.m_pMaterial->m_Type;
            cb.padding = 0;
            out.diffuseTexture = mesh.m_pMaterial->m_DiffuseTextureFilename;
            out.normalTexture = mesh.m_pMaterial->m_NormalMapTextureFilename;
            scene->meshes.push_back(std::move(out));
        }
        return scene;
    }

    DONUT_API void Donut_DestroyPbrtScene(PbrtScene* scene)
    {
        delete scene;
    }

    DONUT_API int Donut_GetPbrtSceneMeshCount(PbrtScene* scene)
    {
        return static_cast<int>(scene->meshes.size());
    }

    DONUT_API int Donut_GetPbrtMeshVertexCount(PbrtScene* scene, int mesh)
    {
        return static_cast<int>(scene->meshes[mesh].vertices.size());
    }

    DONUT_API int Donut_GetPbrtMeshIndexCount(PbrtScene* scene, int mesh)
    {
        return static_cast<int>(scene->meshes[mesh].indices.size());
    }

    // Copies a mesh's vertices into dst: 11 floats each (position, normal, texture coordinates,
    // tangent; 44 bytes, the sample's VertexPositionNormalTextureTangent).
    DONUT_API void Donut_CopyPbrtMeshVertices(PbrtScene* scene, int mesh, float* dst)
    {
        const auto& vertices = scene->meshes[mesh].vertices;
        memcpy(dst, vertices.data(), vertices.size() * sizeof(VertexPositionNormalTextureTangent));
    }

    // Copies a mesh's 32-bit indices into dst.
    DONUT_API void Donut_CopyPbrtMeshIndices(PbrtScene* scene, int mesh, int* dst)
    {
        const auto& indices = scene->meshes[mesh].indices;
        memcpy(dst, indices.data(), indices.size() * sizeof(UINT));
    }

    // Copies a mesh's material into dst: the sample's PrimitiveMaterialBuffer, 24 floats / ints
    // (Kd, Ks, Kr, Kt, opacity, eta as float3s, roughness, then the ints hasDiffuseTexture,
    // hasNormalTexture, hasPerVertexTangents, type, and padding).
    DONUT_API void Donut_CopyPbrtMeshMaterial(PbrtScene* scene, int mesh, void* dst)
    {
        memcpy(dst, &scene->meshes[mesh].material, sizeof(PrimitiveMaterialBuffer));
    }

    // A mesh's diffuse and normal map texture files (full paths, as the scene's file names them),
    // "" for none. Valid as long as the scene.
    DONUT_API const char* Donut_GetPbrtMeshDiffuseTexture(PbrtScene* scene, int mesh)
    {
        return scene->meshes[mesh].diffuseTexture.c_str();
    }

    DONUT_API const char* Donut_GetPbrtMeshNormalTexture(PbrtScene* scene, int mesh)
    {
        return scene->meshes[mesh].normalTexture.c_str();
    }

    // Decodes an image file with WIC into 8-bit RGBA, as DirectXTK's WIC texture loader does for
    // the sample (its JPEG decoder differs a little from Donut's): width x height x 4 bytes into
    // dst (Ref of a `let` int array element, room for width x height ints), or with dst null only
    // the size. Returns width | height << 16, 0 on failure.
    DONUT_API int Donut_DecodeWicImageRGBA8(const char* path, int* dst)
    {
        static bool comInitialized = false;
        if (!comInitialized)
        {
            CoInitializeEx(nullptr, COINIT_MULTITHREADED);
            comInitialized = true;
        }
        IWICImagingFactory* factory = nullptr;
        if (FAILED(CoCreateInstance(CLSID_WICImagingFactory2, nullptr, CLSCTX_INPROC_SERVER, IID_PPV_ARGS(&factory))))
            return 0;
        const int length = MultiByteToWideChar(CP_UTF8, 0, path, -1, nullptr, 0);
        std::wstring widePath(length > 0 ? length - 1 : 0, L'\0');
        MultiByteToWideChar(CP_UTF8, 0, path, -1, widePath.data(), length);

        int result = 0;
        IWICBitmapDecoder* decoder = nullptr;
        IWICBitmapFrameDecode* frame = nullptr;
        IWICFormatConverter* converter = nullptr;
        UINT width = 0, height = 0;
        if (SUCCEEDED(factory->CreateDecoderFromFilename(widePath.c_str(), nullptr, GENERIC_READ, WICDecodeMetadataCacheOnDemand, &decoder)) &&
            SUCCEEDED(decoder->GetFrame(0, &frame)) &&
            SUCCEEDED(frame->GetSize(&width, &height)) &&
            SUCCEEDED(factory->CreateFormatConverter(&converter)) &&
            SUCCEEDED(converter->Initialize(frame, GUID_WICPixelFormat32bppRGBA, WICBitmapDitherTypeErrorDiffusion, nullptr, 0, WICBitmapPaletteTypeMedianCut)))
        {
            if (dst == nullptr || SUCCEEDED(converter->CopyPixels(nullptr, width * 4, width * height * 4, reinterpret_cast<BYTE*>(dst))))
                result = static_cast<int>(width | (height << 16));
        }
        if (converter) converter->Release();
        if (frame) frame->Release();
        if (decoder) decoder->Release();
        factory->Release();
        return result;
    }
}
