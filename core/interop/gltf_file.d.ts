/// <reference path="../donut_handles.d.ts" />
// glTF files' images (Donut_OpenGltfFile's), by stb_image (examples/humanoit_viewer/gltf_file.cpp, linked only into the examples that list it).

// A file's image's RGBA8 texels, its rows unpadded, and into size its width and height: 0 if it can't be decoded. Free them with
// Donut_FreeGltfImage. Any number of threads can at once.
@nodrops declare function Donut_DecodeGltfFileImage(image: int, gltfFile: GltfFileHandle, size: Ref<int>): Ref<int>;
@nodrops declare function Donut_FreeGltfImage(texels: Ref<int>): void;
// A file's path, UTF-8: as given if it's there or absolute, or else relative to the executable's directory. Valid until the next
// call.
@nodrops declare function Donut_FindGltfPath(path: string): string;
// Unpacks what zlib has packed, with its header or without, to size bytes; false if it isn't as many.
@nodrops declare function Donut_InflateGltfData(packed: Ref<u8>, packedSize: int, hasHeader: boolean, dst: Ref<u8>, size: int): boolean;
// Non-zero if the build has the shader that lights the hair with RTXCR's formula (HUMANOIT_RTXCR_DIR).
@nodrops declare function Donut_HasRtxcrHair(): int;
