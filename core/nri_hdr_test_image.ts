// -testOutput's image of a 10-bit or 16-bit float back buffer, as Donut's SaveTextureToFile saves one: blitted
// into sRGB8, so each channel clamped to [0, 1] and sRGB-encoded, opaque. (NriBuffer.readRGBA8 saves the
// 8-bit ones as they are.)
//
// Imported with `import { saveHdrTestImage } from "../../core/nri_hdr_test_image";` (from examples/nri/), which
// adds it to the example's sources.

/// <reference path="nri/nri_interop.d.ts" />
import { Nri, NriBuffer } from "./nri";

// A half float's value (an infinity's: 65536 or more).
export function halfToFloat(h: int) {
    const sign = (h & 0x8000) != 0 ? -1.0 : 1.0;
    const exponent = (h >> 10) & 0x1F;
    const mantissa = h & 0x3FF;
    if (exponent == 0) {
        return sign * mantissa * Math.pow(2.0, -24.0);
    }
    if (exponent == 31 && mantissa != 0) {
        return NaN;
    }
    return sign * (1.0 + mantissa / 1024.0) * Math.pow(2.0, exponent - 15);
}

// A linear channel in 8 bits of sRGB (a NaN's 0).
function encodeSrgb(channel: number): int {
    if (!(channel > 0.0)) {
        return 0;
    }
    const c = Math.min(channel, 1.0);
    const s = c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1.0 / 2.4) - 0.055;
    return Math.floor(s * 255.0 + 0.5);
}

// The texture read back into the buffer, rows rowPitch bytes apart, saved where -testOutput says (without it,
// nothing is); false if it can't be read or written, or the format is neither.
export function saveHdrTestImage(readbackBuffer: NriBuffer, rowPitch: int, width: int, height: int, format: NriFormat): boolean {
    if (Nri.hasTestOutput() == 0) {
        return true;
    }
    const float16 = format == NriFormat.RGBA16_SFLOAT;
    if (!float16 && format != NriFormat.R10_G10_B10_A2_UNORM) {
        return false;
    }
    const rowInts = Math.floor(rowPitch / 4);
    const texels: int[] = [];
    texels.length = rowInts * height;
    if (readbackBuffer.readInts(Ref(texels[0]), texels.length) == 0) {
        return false;
    }
    // Every value a channel can have, encoded.
    const encoded: int[] = [];
    const values = float16 ? 65536 : 1024;
    for (let i = 0; i < values; i++) {
        encoded.push(encodeSrgb(float16 ? halfToFloat(i) : i / 1023.0));
    }
    const pixels: int[] = [];
    pixels.length = width * height;
    for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
            let red = 0;
            let green = 0;
            let blue = 0;
            if (float16) {
                const redGreen = texels[y * rowInts + x * 2];
                red = redGreen & 0xFFFF;
                green = (redGreen >> 16) & 0xFFFF;
                blue = texels[y * rowInts + x * 2 + 1] & 0xFFFF;
            } else {
                const texel = texels[y * rowInts + x];
                red = texel & 0x3FF;
                green = (texel >> 10) & 0x3FF;
                blue = (texel >> 20) & 0x3FF;
            }
            pixels[y * width + x] = encoded[red] | (encoded[green] << 8) | (encoded[blue] << 16) | (255 << 24);
        }
    }
    return Nri.saveTestOutput(Ref(pixels[0]), width, height) != 0;
}
