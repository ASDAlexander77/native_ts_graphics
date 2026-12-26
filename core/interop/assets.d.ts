/// <reference path="../donut_handles.d.ts" />
// Files: glTF, binary files, JSON, image loading, file listing

// A .glb or .gltf file with its buffers, read by cgltf, its path relative to the executable's directory or absolute. Null
// (after logging why) if it can't be read; free it with Donut_CloseGltfFile. (core/donut_gltf.ts makes models and
// meshes of it.)
@nodrops declare function Donut_OpenGltfFile(path: string): GltfFileHandle;
@nodrops declare function Donut_CloseGltfFile(gltfFile: GltfFileHandle): void;
// Whether it keeps glTF's rules, its accessors within their buffers, as cgltf checks it. (Not every file worth reading does:
// render_octomap's splats have an accessor, which nothing uses, that runs past its buffer view.)
@nodrops declare function Donut_IsGltfFileValid(gltfFile: GltfFileHandle): boolean;
// Its JSON, valid as long as it is.
@nodrops declare function Donut_GetGltfFileJson(gltfFile: GltfFileHandle): string;
// count of an accessor's numbers, its components one after the other, as floats (a normalized integer's from 0 or -1 to 1; a
// sparse accessor's too), or as indices. False if it doesn't have as many.
@nodrops declare function Donut_ReadGltfFileFloats(gltfFile: GltfFileHandle, accessor: int, dst: Ref<f32>, count: int): boolean;
@nodrops declare function Donut_ReadGltfFileIndices(gltfFile: GltfFileHandle, accessor: int, dst: Ref<int>, count: int): boolean;
// A file read whole (path relative to the executable's directory), for TypeScript to parse: its
// size, and bytes [offset, offset + count) into dst, an int (0..255) each (0 past the end).
@nodrops declare function Donut_LoadBinaryFile(app: AppHandle, path: string): BinaryFileHandle;
@nodrops declare function Donut_GetBinaryFileSize(binaryFile: BinaryFileHandle): int;
// The file's bytes, valid as long as the file (e.g. for Donut_TranscodeKtx2).
@nodrops declare function Donut_GetBinaryFileData(binaryFile: BinaryFileHandle): Opaque;
@nodrops declare function Donut_CopyBinaryFileBytes(binaryFile: BinaryFileHandle, offset: int, count: int, dst: Ref<int>): void;
// count little-endian 32-bit values from byte offset into dst (Ref of a `let` int array element)
// as ints; those past the end of the file as 0.
@nodrops declare function Donut_CopyBinaryFileUInts(binaryFile: BinaryFileHandle, offset: int, count: int, dst: Ref<int>): void;
// byteSize bytes of the file from fileOffset into a buffer at bufferOffset, copied during the call
// into an open command list (e.g. a model's vertices from the middle of its file).
@nodrops declare function Donut_WriteBufferFromBinaryFile(binaryFile: BinaryFileHandle, commandList: CommandListHandle, buffer: BufferHandle, bufferOffset: int,
    fileOffset: int, byteSize: int): void;
// A static vertex buffer (or index buffer if isIndexBuffer != 0) of byteSize bytes of the file from
// fileOffset, uploaded by an open command list. Null (after logging why) on failure.
@nodrops declare function Donut_CreateStaticBufferFromBinaryFile(app: AppHandle, commandList: CommandListHandle, binaryFile: BinaryFileHandle,
    fileOffset: int, byteSize: int, isIndexBuffer: boolean, debugName: string): BufferHandle;
// Same, as Donut_CreateStaticGeometryBuffer's: also a ByteAddressBuffer for shaders and an acceleration
// structure build input (its size rounded up to whole uints, the rest zeros).
@nodrops declare function Donut_CreateStaticGeometryBufferFromBinaryFile(app: AppHandle, commandList: CommandListHandle, binaryFile: BinaryFileHandle,
    fileOffset: int, byteSize: int, isIndexBuffer: boolean, debugName: string): BufferHandle;
// A texture level (Donut_CreateTextureWithLevels) from the file's bytes at fileOffset, its rows (of
// 4 x 4 blocks for block-compressed formats) rowPitch bytes apart, copied during the call into an
// open command list.
@nodrops declare function Donut_WriteTextureLevelFromBinaryFile(binaryFile: BinaryFileHandle, commandList: CommandListHandle, texture: TextureHandle, mipLevel: int,
    fileOffset: int, rowPitch: int): void;
// Writes byteSize bytes of data (Ref of a `let` array element, or a Donut data pointer) to a file
// (path as given: absolute, or relative to the current directory). 1 on success.
@nodrops declare function Donut_WriteBinaryFile(path: string, data: Opaque, byteSize: int): int;
// An image file (path relative to the executable's directory) decoded with WIC into an RGBA8
// texture as DirectXTK's CreateWICTextureFromFile loads it: one level, sRGB when the file says so
// (a PNG's sRGB chunk, a JPEG's EXIF color space). Its upload recorded into an open command list.
// Windows only; null (after logging why) on failure.
@nodrops declare function Donut_LoadWicTexture(app: AppHandle, commandList: CommandListHandle, path: string, debugName: string): TextureHandle | null;
// Image file, path relative to the executable's directory, uploaded by an open command list.
// sRGB != 0 treats the data as sRGB. Null (after logging why) on failure.
@nodrops declare function Donut_LoadTexture(app: AppHandle, commandList: CommandListHandle, path: string, sRGB: int): TextureHandle;
// Donut_LoadTexture with the full mip chain, each level box filtered from the one above.
@nodrops declare function Donut_LoadTextureWithMips(app: AppHandle, commandList: CommandListHandle, path: string, sRGB: int): TextureHandle;
// A JSON file whose root is an object (owned by the app; null if unreadable), read by path ("a/0/b"): whether there is a
// value, an array's or object's size (-1 if neither), a number, bool or string (defaultValue where missing), and
// component `component` of a 3- or 4-vector (count) as Donut's json::Read reads it (NaN where missing).
@nodrops declare function Donut_LoadJsonDocument(app: AppHandle, path: string): JsonDocumentHandle | null;
@nodrops declare function Donut_JsonHas(json: JsonDocumentHandle, path: string): boolean;
@nodrops declare function Donut_JsonGetSize(json: JsonDocumentHandle, path: string): int;
@nodrops declare function Donut_JsonGetNumber(json: JsonDocumentHandle, path: string, defaultValue: number): number;
@nodrops declare function Donut_JsonGetBool(json: JsonDocumentHandle, path: string, defaultValue: boolean): boolean;
@nodrops declare function Donut_JsonGetString(json: JsonDocumentHandle, path: string, defaultValue: string): string;
@nodrops declare function Donut_JsonGetVector(json: JsonDocumentHandle, path: string, count: int, component: int): number;
// The files in folder matching wildcard (* and ?, case-insensitive): their count; Donut_GetListedFile has their paths.
@nodrops declare function Donut_ListFiles(folder: string, wildcard: string): int;
@nodrops declare function Donut_GetListedFile(index: int): string;
