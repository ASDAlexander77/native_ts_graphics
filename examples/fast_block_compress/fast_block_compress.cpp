// The Xbox ATG FastBlockCompress sample's CPU compressor (fbc_cpu.cpp) for TypeScript, with the aligned
// memory it reads and writes. fbc_image.ts fills the images (the sample's DDS files) and times it;
// fbc_texture.ts wraps these functions as FbcTexture.

#include "fbc_cpu_compat.h"
#include "fbc_cpu.h"

#include "../../core/donut_api.h"

namespace
{
    // The block-compressed formats of Donut_CreateFbcTextureBlocks: nvrhi::Format values (Format in
    // donut_interop.d.ts).
    enum FbcFormat
    {
        FbcFormat_BC1 = 56,
        FbcFormat_BC3 = 60,
        FbcFormat_BC5 = 64,
    };

    // A square texture's levels on the CPU, each 16-byte aligned: RGBA8 images or block-compressed
    // data.
    struct FbcTexture
    {
        uint32_t width = 0;
        DXGI_FORMAT format = DXGI_FORMAT_R8G8B8A8_UNORM;
        std::unique_ptr<uint8_t, aligned_deleter> memory;
        std::vector<D3D12_SUBRESOURCE_DATA> levels;
    };

    inline uintptr_t AlignUp16(uintptr_t value)
    {
        return (value + 15) & ~uintptr_t(15);
    }

    DXGI_FORMAT ToDxgiFormat(int format)
    {
        switch (format)
        {
        case FbcFormat_BC1: return DXGI_FORMAT_BC1_UNORM;
        case FbcFormat_BC3: return DXGI_FORMAT_BC3_UNORM;
        case FbcFormat_BC5: return DXGI_FORMAT_BC5_UNORM;
        default: return DXGI_FORMAT_UNKNOWN;
        }
    }
}

extern "C"
{
    // An image's levels to fill, as the compressor reads them: RGBA8, each level 16-byte aligned with a
    // natural pitch, at least 4x4.
    DONUT_API FbcTexture* Donut_CreateFbcTexture(int width, int levels)
    {
        auto texture = std::make_unique<FbcTexture>();
        texture->width = uint32_t(width);
        size_t totalSize = 0;
        for (int level = 0; level < levels; ++level)
        {
            const size_t mipSize = std::max(width >> level, 4);
            totalSize += AlignUp16(mipSize * mipSize * 4);
        }
        texture->memory.reset(static_cast<uint8_t*>(FbcAlignedMalloc(totalSize, 16)));
        const uint8_t* data = texture->memory.get();
        for (int level = 0; level < levels; ++level)
        {
            const intptr_t mipSize = std::max(width >> level, 4);
            texture->levels.push_back({ data, mipSize * 4, mipSize * mipSize * 4 });
            data += AlignUp16(mipSize * mipSize * 4);
        }
        return texture.release();
    }

    // Levels of blocks for the compressor to fill; null if it can't.
    DONUT_API FbcTexture* Donut_CreateFbcTextureBlocks(int width, int levels, int format)
    {
        auto texture = std::make_unique<FbcTexture>();
        texture->width = uint32_t(width);
        texture->format = ToDxgiFormat(format);
        CompressorCPU compressor;
        const HRESULT hr = compressor.Prepare(texture->width, texture->format, uint32_t(levels), texture->memory, texture->levels);
        return hr == S_OK ? texture.release() : nullptr;
    }

    // The sample's CPU compression of an image's first levels into blocks, all of them; 0 on failure.
    DONUT_API int Donut_CompressFbcTexture(FbcTexture* fbcTexture, FbcTexture* blocks)
    {
        if (blocks->levels.size() > fbcTexture->levels.size() || blocks->width != fbcTexture->width)
            return 0;
        CompressorCPU compressor;
        return compressor.Compress(blocks->width, uint32_t(blocks->levels.size()), fbcTexture->levels.data(), blocks->format,
            blocks->levels.data()) == S_OK ? 1 : 0;
    }

    DONUT_API int Donut_GetFbcTextureWidth(FbcTexture* fbcTexture)
    {
        return static_cast<int>(fbcTexture->width);
    }

    DONUT_API int Donut_GetFbcTextureLevelCount(FbcTexture* fbcTexture)
    {
        return static_cast<int>(fbcTexture->levels.size());
    }

    // A level's data, its rows (of pixels, or of 4x4 blocks) rowPitch bytes apart, valid until the
    // texture is freed.
    DONUT_API const void* Donut_GetFbcTextureLevelData(FbcTexture* fbcTexture, int level)
    {
        return fbcTexture->levels[size_t(level)].pData;
    }

    DONUT_API int Donut_GetFbcTextureLevelRowPitch(FbcTexture* fbcTexture, int level)
    {
        return static_cast<int>(fbcTexture->levels[size_t(level)].RowPitch);
    }

    DONUT_API void Donut_DestroyFbcTexture(FbcTexture* fbcTexture)
    {
        delete fbcTexture;
    }
}
