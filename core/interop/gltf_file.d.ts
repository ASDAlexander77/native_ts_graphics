/// <reference path="../donut_handles.d.ts" />
// glTF files, by cgltf and stb_image (examples/humanoit_viewer/gltf_file.cpp, linked only into the examples that list it).

// Handles of the module's objects (see donut_handles.d.ts).
@cpp declare class GltfFileHandle { private readonly __gltfFile: index; }

// A .glb or .gltf file with its buffers, its path relative to the executable's directory or absolute. Null (after
// logging why) if it can't be read or isn't valid; free it with Donut_CloseGltfFile.
@nodrops declare function Donut_OpenGltfFile(path: string): GltfFileHandle;
@nodrops declare function Donut_CloseGltfFile(gltfFile: GltfFileHandle): void;
// Its JSON, valid as long as it is.
@nodrops declare function Donut_GetGltfFileJson(gltfFile: GltfFileHandle): string;
// count of an accessor's numbers, its components one after the other, as floats (a normalized integer's from 0 or -1 to 1; a
// sparse accessor's too), or as indices. False if it doesn't have as many.
@nodrops declare function Donut_ReadGltfFileFloats(gltfFile: GltfFileHandle, accessor: int, dst: Ref<f32>, count: int): boolean;
@nodrops declare function Donut_ReadGltfFileIndices(gltfFile: GltfFileHandle, accessor: int, dst: Ref<int>, count: int): boolean;
// An image's RGBA8 texels, its rows unpadded, and into size its width and height: 0 if it can't be decoded. Free them with
// Donut_FreeGltfImage. Any number of threads can at once.
@nodrops declare function Donut_DecodeGltfFileImage(gltfFile: GltfFileHandle, image: int, size: Ref<int>): Ref<int>;
@nodrops declare function Donut_FreeGltfImage(texels: Ref<int>): void;
// A file's path, UTF-8: as given if it's there or absolute, or else relative to the executable's directory. Valid until the next
// call.
@nodrops declare function Donut_FindGltfPath(path: string): string;
// Unpacks what zlib has packed, with its header or without, to size bytes; false if it isn't as many.
@nodrops declare function Donut_InflateGltfData(packed: Ref<u8>, packedSize: int, hasHeader: boolean, dst: Ref<u8>, size: int): boolean;
// Non-zero if the build has the shader that lights the hair with RTXCR's formula (HUMANOIT_RTXCR_DIR).
@nodrops declare function Donut_HasRtxcrHair(): int;
