// A character's textures: decoded, an iris' relief put into its alpha, and their levels down to a texel made. Each on a thread
// of its own: gltf_character.ts starts them while it makes the rest of the model.
//
// Imported with `import { TextureLevels, decodeTexture } from "./gltf_textures";` and listed in humanoit_viewer's sources.

/// <reference path="../../core/donut_interop.d.ts" />

import { GltfFile } from "../../core/donut";
import { GltfTools } from "./gltf_file";

// The C library's, in single precision.
@nodrops declare function powf(x: f32, y: f32): f32;

const BYTE = <f32>255.0;
const HALF = <f32>0.5;
const ZERO = <f32>0.0;
const ONE = <f32>1.0;

// (A quotient of two f32 is a double: they are all made f32 again, or what is added to them would be more exact than the rest.)

// Which image is decoded, and how.
@final
export class TextureSource {
    // Of an iris: the image of the normal map its alpha is to be the height of (-1 for none), or whether that's to be none.
    relief: int = -1;
    flat = false;

    constructor(readonly image: int, readonly srgb: boolean, readonly repeat: boolean) {}
}

// Its levels' RGBA8 texels, red lowest, the rows unpadded. None if it couldn't be decoded.
@final
export class TextureLevels {
    width: int = 0;
    height: int = 0;
    levels: int[][] = [];
}

function toByte(x: f32): int {
    return x <= ZERO ? 0 : x >= BYTE ? 255 : <int>x;
}

// An image's texels, none if it can't be decoded.
function decodeImage(file: GltfFile, image: int, size: int[]): int[] {
    const texels: int[] = [];
    const decoded = GltfTools.decodeGltfFileImage(image, file.handle, Ref(size[0]));
    const count = size[0] * size[1];
    if (count > 0) {
        texels.length = count;
        for (let i = 0; i < count; i++) {
            texels[i] = Deref(decoded[i]);
        }
        GltfTools.freeImage(decoded);
    }
    return texels;
}

// Adds half of what one row or column of a normal map's slopes add up to, to sum. The slopes are the differences of the texels
// to both sides, so even and odd texels are apart from each other; what's left at the end is spread over the way.
function integrate(normals: int[], sum: f32[], first: int, step: int, count: int, shift: int, line: f32[]) {
    const middle = <f32>127.5;
    for (let start = 0; start < 2 && start < count; start++) {
        line[start] = ZERO;
        let last = start;
        for (let i = start + 2; i < count; i += 2) {
            const n = normals[first + (i - 1) * step];
            const up = <f32>((<f32>((n >> 16) & 255) - middle) / middle);
            const z = up > <f32>0.05 ? up : <f32>0.05;
            const side = (n >> shift) & 255;
            // (A flat texel's 127.5 is stored as 128.)
            const slope = side == 128 ? ZERO : <f32>(<f32>((<f32>side - middle) / middle) / z);
            line[i] = line[i - 2] - slope;
            last = i;
        }
        const rest = line[last];
        const way = <f32>(last > start ? last - start : 1);
        for (let i = start; i <= last; i += 2) {
            line[i] = line[i] - <f32>(rest * <f32>(i - start) / way);
        }
    }
    for (let i = 0; i < count; i++) {
        const at = first + i * step;
        sum[at] = sum[at] + HALF * line[i];
    }
}

// Puts the height a normal map of Humanoit's (cornea.js' portableEye) was made of back into the alpha of texels as large: it's
// 0.5 at the image's edges, and the mean of what the rows and the columns add up to.
function restoreHeight(texels: int[], normals: int[], width: int, height: int) {
    const sum: f32[] = [];
    sum.length = width * height;
    for (let i = 0; i < width * height; i++) {
        sum[i] = ZERO;
    }
    const line: f32[] = [];
    line.length = width > height ? width : height;
    for (let y = 0; y < height; y++) {
        integrate(normals, sum, y * width, 1, width, 0, line);
    }
    for (let x = 0; x < width; x++) {
        integrate(normals, sum, x, width, height, 8, line);
    }
    for (let i = 0; i < width * height; i++) {
        texels[i] = (texels[i] & 0xFFFFFF) | (toByte(<f32>128.0 + BYTE * sum[i] + HALF) << 24);
    }
}

function encode(c: f32, srgb: boolean): int {
    if (srgb) {
        c = c <= <f32>0.0031308 ? c * <f32>12.92 : <f32>1.055 * powf(c, <f32>(ONE / <f32>2.4)) - <f32>0.055;
    }
    return toByte(c * BYTE + HALF);
}

// The next level, each texel the mean of the four over it: of their linear values for sRGB, their colors weighted by their alpha
// (a cutout's edge doesn't take the color of what isn't there).
function nextLevel(above: int[], width: int, height: int, srgb: boolean, toLinear: f32[]): int[] {
    const w = width > 1 ? width >> 1 : 1;
    const h = height > 1 ? height >> 1 : 1;
    const right = width > 1 ? 1 : 0;
    const down = height > 1 ? width : 0;
    const level: int[] = [];
    level.length = w * h;
    // The last texel's mean: many are the same as the one before.
    let sameA: int = 0;
    let sameB: int = 0;
    let sameC: int = 0;
    let sameD: int = 0;
    let mean: int = 0;
    let first = true;
    for (let y = 0; y < h; y++) {
        for (let x = 0; x < w; x++) {
            const at = 2 * y * width + 2 * x;
            const a = above[at];
            const b = above[at + right];
            const c = above[at + down];
            const d = above[at + down + right];
            if (first || a != sameA || b != sameB || c != sameC || d != sameD) {
                first = false;
                sameA = a;
                sameB = b;
                sameC = c;
                sameD = d;
                const aa = <f32>(<f32>((a >> 24) & 255) / BYTE);
                const ab = <f32>(<f32>((b >> 24) & 255) / BYTE);
                const ac = <f32>(<f32>((c >> 24) & 255) / BYTE);
                const ad = <f32>(<f32>((d >> 24) & 255) / BYTE);
                const alpha = aa + ab + ac + ad;
                mean = toByte(alpha * <f32>0.25 * BYTE + HALF) << 24;
                for (let shift = 0; shift < 24; shift += 8) {
                    const la = toLinear[(a >> shift) & 255];
                    const lb = toLinear[(b >> shift) & 255];
                    const lc = toLinear[(c >> shift) & 255];
                    const ld = toLinear[(d >> shift) & 255];
                    const color: f32 = alpha > ZERO ? <f32>((la * aa + lb * ab + lc * ac + ld * ad) / alpha) : (la + lb + lc + ld) * <f32>0.25;
                    mean = mean | (encode(color, srgb) << shift);
                }
            }
            level[y * w + x] = mean;
        }
    }
    return level;
}

// Makes a texture's levels. How many: none if the image can't be decoded. Any number of threads can at once.
export function decodeTexture(texture: TextureLevels, file: GltfFile, image: int, relief: int, flat: boolean, srgb: boolean): int {
    const size: int[] = [0, 0];
    const texels = decodeImage(file, image, size);
    if (texels.length == 0) {
        return 0;
    }
    let width = size[0];
    let height = size[1];
    texture.width = width;
    texture.height = height;
    if (relief >= 0 || flat) {
        for (let i = 0; i < texels.length; i++) {
            texels[i] = (texels[i] & 0xFFFFFF) | (128 << 24);
        }
        if (relief >= 0) {
            const normals = decodeImage(file, relief, size);
            if (normals.length > 0 && size[0] == width && size[1] == height) {
                restoreHeight(texels, normals, width, height);
            }
        }
    }
    const toLinear: f32[] = [];
    for (let i = 0; i < 256; i++) {
        const c = <f32>(<f32>i / BYTE);
        toLinear.push(!srgb ? c : c <= <f32>0.04045 ? <f32>(c / <f32>12.92) : powf(<f32>((c + <f32>0.055) / <f32>1.055), <f32>2.4));
    }
    texture.levels.push(texels);
    while (width > 1 || height > 1) {
        const next = nextLevel(texture.levels[texture.levels.length - 1], width, height, srgb, toLinear);
        texture.levels.push(next);
        width = width > 1 ? width >> 1 : 1;
        height = height > 1 ? height >> 1 : 1;
    }
    return texture.levels.length;
}
