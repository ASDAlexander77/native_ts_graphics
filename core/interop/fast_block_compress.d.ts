/// <reference path="../donut_handles.d.ts" />
/// <reference path="resources.d.ts" />
// FBC block compression of DDS images (examples/fast_block_compress/fast_block_compress.cpp)

// Handles of the module's objects (see donut_handles.d.ts).
@cpp declare class FbcTextureHandle { private readonly __fbcTexture: index; }

// Memory of the Xbox ATG FastBlockCompress sample's CPU compressor (examples/fast_block_compress/fbc_cpu.cpp), linked only into the
// examples that list it: an image's levels for it to read, RGBA8, 16-byte aligned with natural pitches, at least 4x4 (smaller ones
// repeated). examples/fast_block_compress/fbc_image.ts fills them. Free it with Donut_DestroyFbcTexture.
@nodrops declare function Donut_CreateFbcTexture(width: int, levels: int): FbcTextureHandle;
// Levels of BC1_UNORM, BC3_UNORM or BC5_UNORM blocks for it to write; null for a size or format it hasn't.
@nodrops declare function Donut_CreateFbcTextureBlocks(width: int, levels: int, format: Format): FbcTextureHandle | null;
// Compresses an image's first levels into such blocks, as many as those have; 0 on failure.
@nodrops declare function Donut_CompressFbcTexture(fbcTexture: FbcTextureHandle, blocks: FbcTextureHandle): int;
@nodrops declare function Donut_GetFbcTextureWidth(fbcTexture: FbcTextureHandle): int;
@nodrops declare function Donut_GetFbcTextureLevelCount(fbcTexture: FbcTextureHandle): int;
// A level's data, its rows (of pixels, or of 4x4 blocks) rowPitch bytes apart, valid until the
// texture is freed.
@nodrops declare function Donut_GetFbcTextureLevelData(fbcTexture: FbcTextureHandle, level: int): Opaque;
@nodrops declare function Donut_GetFbcTextureLevelRowPitch(fbcTexture: FbcTextureHandle, level: int): int;
@nodrops declare function Donut_DestroyFbcTexture(fbcTexture: FbcTextureHandle): void;
