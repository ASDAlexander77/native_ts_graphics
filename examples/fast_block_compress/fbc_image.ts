// The Xbox ATG FastBlockCompress sample's CPU side: its DDS images as RGBA8 levels, laid out as its CPU compressor reads them, and
// that compressor's work, timed. The compressor is the sample's own (fbc_cpu.cpp), on FbcTexture (fbc_texture.ts).
//
// Imported with `import { decodeImage, compressImage } from "./fbc_image";` and listed in fast_block_compress's sources with
// fbc_texture.ts, fast_block_compress.cpp and fbc_cpu.cpp.
//
// Copyright (c) Microsoft Corporation. All rights reserved.
// This code is licensed under the MIT License (MIT).

/// <reference path="../../core/donut_interop.d.ts" />

import { Format } from "../../core/donut";
import { FbcTexture } from "./fbc_texture";

// The header's size, and its members' places, in ints.
const HEADER_SIZE: int = 128;
const HEIGHT: int = 3;
const WIDTH: int = 4;
const LEVELS: int = 7;
const PIXEL_FLAGS: int = 20;
const BIT_COUNT: int = 22;
const RED_MASK: int = 23;
const GREEN_MASK: int = 24;
const BLUE_MASK: int = 25;
const ALPHA_MASK: int = 26;

const MAGIC: int = 0x20534444; // "DDS "
const PIXEL_FLAG_RGB: int = 0x40;
const MOST_LEVELS: int = 15;
const LARGEST_SIZE: int = 16384;

function refuse(why: string): FbcTexture {
    console.error(`decodeImage: ${why}`);
    return new FbcTexture(null);
}

// A DDS file in memory of the sample's kind: square, a power of two, 32-bit B8G8R8A8, B8G8R8X8 or R8G8B8A8 (a legacy header), every
// level. The levels are RGBA8 (X8 alpha read as 255, as D3D does), 16-byte aligned with natural pitches, the 2x2 and 1x1 ones
// repeated to 4x4 (their top-left 2x2 / 1x1 texels are the level). A null handle (after printing why) on failure; destroy it.
export function decodeImage(data: Ref<u8>, byteSize: int): FbcTexture {
    const words = <Ref<int>>data;
    if (byteSize < HEADER_SIZE || Deref(words[0]) != MAGIC) {
        return refuse("not a DDS file");
    }
    const width = Deref(words[WIDTH]);
    const levels = Deref(words[LEVELS]) == 0 ? 1 : Deref(words[LEVELS]);
    if ((Deref(words[PIXEL_FLAGS]) & PIXEL_FLAG_RGB) == 0 || Deref(words[BIT_COUNT]) != 32 || Deref(words[GREEN_MASK]) != 0xff00) {
        return refuse("unsupported source format");
    }
    const red = Deref(words[RED_MASK]);
    const blue = Deref(words[BLUE_MASK]);
    // B8G8R8A8 / B8G8R8X8, not R8G8B8A8.
    const swapped = red == 0xff0000 && blue == 0xff;
    if (!swapped && (red != 0xff || blue != 0xff0000)) {
        return refuse("unsupported source format");
    }
    // B8G8R8X8.
    const opaque = swapped && Deref(words[ALPHA_MASK]) == 0;
    if (width != Deref(words[HEIGHT]) || width <= 16 || width > LARGEST_SIZE || (width & (width - 1)) != 0 || levels < 1
        || levels > MOST_LEVELS) {
        return refuse("the sample supports square, power-of-two textures larger than 16x16");
    }
    let size: number = <number>HEADER_SIZE;
    for (let level = 0; level < levels; level++) {
        const side = levelSize(width, level);
        size += <number>side * side * 4.0;
    }
    if (byteSize < size) {
        return refuse("not enough source data");
    }

    const texture = FbcTexture.create(width, levels);
    let first: int = HEADER_SIZE / 4;
    for (let level = 0; level < levels; level++) {
        const side = levelSize(width, level);
        // 2x2 repeated (originally used by D3DX) as 0 1 0 1, 2 3 2 3 twice; 1x1 to all 16.
        const target = side < 4 ? 4 : side;
        const texels = <Ref<int>>texture.getLevelData(level);
        for (let y = 0; y < target; y++) {
            const from = first + (y % side) * side;
            const to = y * target;
            for (let x = 0; x < target; x++) {
                let texel = Deref(words[from + (x & (side - 1))]);
                if (swapped) {
                    texel = ((texel >>> 16) & 0xff) | ((texel & 0xff) << 16) | (texel & 0xff00) | (opaque ? 0xff000000 : texel & 0xff000000);
                }
                Deref(texels[to + x]) = texel;
            }
        }
        first += side * side;
    }
    return texture;
}

function levelSize(width: int, level: int): int {
    const size = width >> level;
    return size < 1 ? 1 : size;
}

// Compresses such an image's first levels into BC1_UNORM, BC3_UNORM or BC5_UNORM; a null handle on failure. Its milliseconds
// (without the allocation) are times[slot].
function compressLevels(image: FbcTexture, format: Format, levels: int, times: f32[], slot: int): FbcTexture {
    const blocks = FbcTexture.createBlocks(image.getWidth(), levels, format);
    if (blocks.isNull()) {
        console.error("compressImage: cannot make the blocks");
        return blocks;
    }
    const start = performance.now();
    const done = image.compress(blocks) != 0;
    times[slot] = <f32>(performance.now() - start);
    if (!done) {
        console.error("compressImage: compression failed");
        blocks.destroy();
        return new FbcTexture(null);
    }
    return blocks;
}

// The sample's CPU compression of an image: its top level alone, then every level, which it returns (rows of 4x4 blocks; destroy
// it). times gets the milliseconds of each. A null handle (after printing why) on failure.
export function compressImage(image: FbcTexture, format: Format, times: f32[]): FbcTexture {
    const top = compressLevels(image, format, 1, times, 0);
    if (top.isNull()) {
        return top;
    }
    top.destroy();
    return compressLevels(image, format, image.getLevelCount(), times, 1);
}
