// An image file's texture with the mip chain Donut's TextureCache gives the images it loads: the image, and
// levels below it to be rendered into from the level above (Donut blits each), for the NRI ports of Donut
// examples, so their frames match the Donut example's.
//
// Imported with `import { loadImageWithMipChain } from "../../core/nri_mip_chain";` (from examples/nri/), which
// adds it to the example's sources.

/// <reference path="nri/nri_interop.d.ts" />
import { NriDevice, NriFile, NriQueue, NriTexture } from "./nri";

// 1 + floor(log2(size)), in float as Donut computes it (GetMipLevelsNum): a level less for a size of 8192.
function donutMipCount(size: int): int {
    return <int>Math.floor(Math.fround(Math.fround(Math.log(size)) / Math.fround(Math.log(2.0)))) + 1;
}

/**
 * The image file (RGB or RGBA) at path as an RGBA8 texture (srgb: RGBA8_SRGB) with Donut's mip chain, the levels
 * below the first zeros; left in NriTextureState.ShaderResource. Null (after printing why) on failure.
 */
export function loadImageWithMipChain(device: NriDevice, queue: NriQueue, path: string, srgb: boolean): NriTexture | null {
    const size: int[] = [0, 0, 0];
    const texels = NriFile.loadImageTexels(path, Ref(size[0]));
    if (!texels) {
        return null;
    }
    const width = size[0];
    const height = size[1];
    // Donut keeps one- and two-channel images as R8 and RG8 textures: not these.
    if (size[2] < 3) {
        console.log(`ERROR: ${path} isn't an RGB or RGBA image`);
        texels.destroy();
        return null;
    }
    // (a level's first texel in the file, -1 for zeros, and its row's bytes)
    const levels: int[] = [0, width * 4];
    const mipCount = donutMipCount(Math.min(width, height));
    for (let mip = 1; mip < mipCount; mip++) {
        levels.push(-1);
        levels.push(Math.max(width >> mip, 1) * 4);
    }
    const texture = device.createTextureFromFileLevels(queue, texels, width, height, mipCount, 1,
        srgb ? NriFormat.RGBA8_SRGB : NriFormat.RGBA8_UNORM, 1, Ref(levels[0]));
    texels.destroy();
    return texture;
}
