// DDS files as textures: as tools/ktx_to_dds.py writes them (a DX10 header; 2D textures, texture arrays and
// cubemaps, each layer with all its mips, rows packed), or with a FourCC (DXT1, BC5U, R16F).
// NRIFramework's loader (NriDevice.loadTexture) reads one layer of at most.
//
// Imported with `import { DdsTexture } from "../../core/nri_dds";` (from examples/nri/), which adds it to
// the example's sources.

/// <reference path="nri/nri_interop.d.ts" />
import { IntFile } from "./int_file";
import { NriDevice, NriFile, NriQueue, NriTexture } from "./nri";

// The headers, in ints: "DDS ", then the DDS_HEADER's 31, then the DDS_HEADER_DXT10's 5, if its FourCC says so.
const LEGACY_HEADER_INTS: int = 32;
const HEADER_INTS: int = 37;
const HEIGHT: int = 3;
const WIDTH: int = 4;
const MIP_COUNT: int = 7;
const FOUR_CC: int = 21;
const CAPS2: int = 28;
const DXGI_FORMAT: int = 32;
const RESOURCE_DIMENSION: int = 33;
const MISC_FLAG: int = 34;
const ARRAY_SIZE: int = 35;

const MAGIC: int = 0x20534444;            // "DDS "
const FOUR_CC_DX10: int = 0x30315844;
const FOUR_CC_DXT1: int = 0x31545844;
const FOUR_CC_BC5U: int = 0x55354342;
const FOUR_CC_ATI2: int = 0x32495441;
const FOUR_CC_R16F: int = 111;            // D3DFMT_R16F
const CAPS2_CUBEMAP: int = 0x200;
const MISC_TEXTURECUBE: int = 0x4;
const DIMENSION_TEXTURE2D: int = 3;

enum DxgiFormat {
    R16G16B16A16_FLOAT = 10,
    R8G8B8A8_UNORM = 28,
    R8G8B8A8_UNORM_SRGB = 29,
    R16_FLOAT = 54,
    R16_UNORM = 56,
    BC1_UNORM = 71,
    BC1_UNORM_SRGB = 72,
    BC5_UNORM = 83,
    BC7_UNORM = 98,
    BC7_UNORM_SRGB = 99
}

// A format's NRI one, and the bytes of a texel, or of a block of blockSize x blockSize of them.
class TexelFormat {
    constructor(public readonly format: NriFormat, public readonly byteSize: int, public readonly blockSize: int) {
    }

    rowPitch(width: int): int {
        return Math.floor((width + this.blockSize - 1) / this.blockSize) * this.byteSize;
    }

    // Of a level, its rows packed.
    levelSize(width: int, height: int): int {
        return this.rowPitch(width) * Math.floor((height + this.blockSize - 1) / this.blockSize);
    }
}

// What a file's headers say, and where its texels start.
class DdsHeader {
    width: int = 0;
    height: int = 0;
    mipCount: int = 1;
    // Array elements, six (+X, -X, +Y, -Y, +Z, -Z) for each of a cubemap's.
    layerCount: int = 1;
    format: int = 0;
    dataOffset: int = 0;

    // False (after printing why) if the file isn't one it can read.
    read(file: NriFile, path: string): boolean {
        const ints = IntFile.readInts(file, HEADER_INTS);
        if (ints.length < LEGACY_HEADER_INTS || ints[0] != MAGIC) {
            console.log(`ERROR: ${path} isn't a DDS file`);
            return false;
        }
        this.height = ints[HEIGHT];
        this.width = ints[WIDTH];
        this.mipCount = Math.max(ints[MIP_COUNT], 1);
        if (this.width <= 0 || this.height <= 0) {
            console.log(`ERROR: ${path} has no texels`);
            return false;
        }
        const fourCC = ints[FOUR_CC];
        if (fourCC == FOUR_CC_DX10) {
            if (ints.length < HEADER_INTS) {
                console.log(`ERROR: ${path} is shorter than its header says`);
                return false;
            }
            if (ints[RESOURCE_DIMENSION] != DIMENSION_TEXTURE2D) {
                console.log(`ERROR: ${path} isn't a 2D texture, texture array or cubemap`);
                return false;
            }
            this.format = ints[DXGI_FORMAT];
            this.layerCount = Math.max(ints[ARRAY_SIZE], 1) * ((ints[MISC_FLAG] & MISC_TEXTURECUBE) != 0 ? 6 : 1);
            this.dataOffset = HEADER_INTS * 4;
            return true;
        }
        if (fourCC == FOUR_CC_DXT1) {
            this.format = DxgiFormat.BC1_UNORM;
        } else if (fourCC == FOUR_CC_BC5U || fourCC == FOUR_CC_ATI2) {
            this.format = DxgiFormat.BC5_UNORM;
        } else if (fourCC == FOUR_CC_R16F) {
            this.format = DxgiFormat.R16_FLOAT;
        } else {
            console.log(`ERROR: ${path} has an unsupported FourCC`);
            return false;
        }
        this.layerCount = (ints[CAPS2] & CAPS2_CUBEMAP) != 0 ? 6 : 1;
        this.dataOffset = LEGACY_HEADER_INTS * 4;
        return true;
    }

    // Its texels' format, the sRGB variant of the ones that have it if asked; null for one it doesn't know.
    texelFormat(srgb: boolean): TexelFormat | null {
        switch (this.format) {
            case DxgiFormat.R8G8B8A8_UNORM:
                return new TexelFormat(srgb ? NriFormat.RGBA8_SRGB : NriFormat.RGBA8_UNORM, 4, 1);
            case DxgiFormat.R8G8B8A8_UNORM_SRGB:
                return new TexelFormat(NriFormat.RGBA8_SRGB, 4, 1);
            case DxgiFormat.R16_UNORM:
                return new TexelFormat(NriFormat.R16_UNORM, 2, 1);
            case DxgiFormat.R16_FLOAT:
                return new TexelFormat(NriFormat.R16_SFLOAT, 2, 1);
            case DxgiFormat.R16G16B16A16_FLOAT:
                return new TexelFormat(NriFormat.RGBA16_SFLOAT, 8, 1);
            case DxgiFormat.BC1_UNORM:
                return new TexelFormat(srgb ? NriFormat.BC1_RGBA_SRGB : NriFormat.BC1_RGBA_UNORM, 8, 4);
            case DxgiFormat.BC1_UNORM_SRGB:
                return new TexelFormat(NriFormat.BC1_RGBA_SRGB, 8, 4);
            case DxgiFormat.BC5_UNORM:
                return new TexelFormat(NriFormat.BC5_RG_UNORM, 16, 4);
            case DxgiFormat.BC7_UNORM:
                return new TexelFormat(srgb ? NriFormat.BC7_RGBA_SRGB : NriFormat.BC7_RGBA_UNORM, 16, 4);
            case DxgiFormat.BC7_UNORM_SRGB:
                return new TexelFormat(NriFormat.BC7_RGBA_SRGB, 16, 4);
        }
        return null;
    }
}

@final
export class DdsTexture {
    // A file (its path relative to the executable's directory) in device memory with all its layers and mips
    // (RGBA8, BC1 and BC7 as sRGB if asked, as Donut's sRGB loads), uploaded on the queue, which this waits
    // for, and left in NriTextureState.ShaderResource; null (after printing why) if it can't be read.
    static load(device: NriDevice, queue: NriQueue, path: string, srgb: boolean): NriTexture | null {
        const file = NriFile.load(path);
        if (!file) {
            return null;
        }
        const texture = DdsTexture.loadLevels(device, queue, file, path, srgb);
        file.destroy();
        return texture;
    }

    // The first level of an RGBA8 file in a texture with the whole mip chain below it (1 +
    // floor(log2(max(width, height))) levels, NriTexture.getMipNum's), the others zeros, to be rendered into
    // (NriTexture.createColorAttachmentMipView): as Donut's loadStagingTexture and createMipmappedRenderTarget
    // with the first level copied in. Else as load.
    static loadWithMipChain(device: NriDevice, queue: NriQueue, path: string, srgb: boolean): NriTexture | null {
        const file = NriFile.load(path);
        if (!file) {
            return null;
        }
        const texture = DdsTexture.loadFirstLevel(device, queue, file, path, srgb);
        file.destroy();
        return texture;
    }

    private static loadLevels(device: NriDevice, queue: NriQueue, file: NriFile, path: string, srgb: boolean): NriTexture | null {
        const header = new DdsHeader();
        if (!header.read(file, path)) {
            return null;
        }
        const texels = header.texelFormat(srgb);
        if (!texels) {
            console.log(`ERROR: ${path} has an unsupported format (DXGI ${header.format})`);
            return null;
        }
        // Layer by layer, each with its mips (NRI's order too).
        const levels: int[] = [];
        let offset = header.dataOffset;
        for (let layer = 0; layer < header.layerCount; layer++) {
            for (let mip = 0; mip < header.mipCount; mip++) {
                const width = Math.max(header.width >> mip, 1);
                levels.push(offset);
                levels.push(texels.rowPitch(width));
                offset += texels.levelSize(width, Math.max(header.height >> mip, 1));
                if (offset > file.getSize()) {
                    console.log(`ERROR: ${path} is shorter than its header says`);
                    return null;
                }
            }
        }
        return device.createTextureFromFileLevels(queue, file, header.width, header.height, header.mipCount, header.layerCount,
            texels.format, 0, Ref(levels[0]));
    }

    private static loadFirstLevel(device: NriDevice, queue: NriQueue, file: NriFile, path: string, srgb: boolean): NriTexture | null {
        const header = new DdsHeader();
        if (!header.read(file, path)) {
            return null;
        }
        const texels = header.texelFormat(srgb);
        if (!texels || texels.byteSize != 4) {
            console.log(`ERROR: ${path} isn't an RGBA8 2D texture`);
            return null;
        }
        if (header.dataOffset + texels.levelSize(header.width, header.height) > file.getSize()) {
            console.log(`ERROR: ${path} is shorter than its header says`);
            return null;
        }
        const levels: int[] = [header.dataOffset, texels.rowPitch(header.width)];
        let mipCount = 1;
        while ((Math.max(header.width, header.height) >> mipCount) > 0) {
            // (no texels of the file: zeros)
            levels.push(-1);
            levels.push(texels.rowPitch(Math.max(header.width >> mipCount, 1)));
            mipCount++;
        }
        return device.createTextureFromFileLevels(queue, file, header.width, header.height, mipCount, 1, texels.format, 1,
            Ref(levels[0]));
    }
}
